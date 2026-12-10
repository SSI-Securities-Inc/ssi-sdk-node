import axios from 'axios';
import { APIError, SSIError } from '../exceptions.js';
import { abortableSleep, isTimeoutError } from '../utils/retry.js';

/**
 * Automatic retry of REST GET requests on transient failures.
 *
 * Retried: HTTP 502/503/504, network-level connection errors (no HTTP response) and request
 * timeouts, all out of ONE budget (`maxGetRetries`). Never retried: 4xx, 500, 429 (it has its own
 * wait in `RestClient.request`), TLS/certificate errors and a call cancelled by the caller. The
 * caller must only use this for the HTTP method GET; orders and other writes are never replayed.
 */

/** Default of `Config.maxGetRetries`: retries after the first call, so at most 4 calls in total. */
export const DEFAULT_MAX_GET_RETRIES = 3;
/** Largest accepted `Config.maxGetRetries`. */
export const MAX_ALLOWED_GET_RETRIES = 10;

const BASE_DELAY_MS = 500;
const MAX_STEP_DELAY_MS = 5_000;
const MAX_TOTAL_DELAY_MS = 15_000;
const MAX_RETRY_AFTER_MS = 10_000;
/** A Retry-After above this many seconds is a bad value and is ignored (not clamped). */
const IGNORE_RETRY_AFTER_ABOVE_S = 86_400;
const MAX_EXPONENT = 10;
const JITTER_FRACTION = 0.25;
const IMF_FIXDATE = /^([A-Z][a-z]{2}), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export type RetryKind = 'timeout' | 'status' | 'connection';

/** A replayable failure: its kind, the HTTP status (0 when none) and a valid Retry-After in ms. */
export interface RetryCause {
  kind: RetryKind;
  status: number;
  retryAfterMs?: number;
}

/**
 * Epoch ms of a strict IMF-fixdate (`Sun, 06 Nov 1994 08:49:37 GMT`), or undefined when it is not
 * a real moment: unknown or wrong-case day/month name, a day that does not exist in that month
 * ("31 Feb"), a time past 23:59:59, or a weekday name that does not match the date. The parts are
 * checked by building the date with `Date.UTC` and reading them back, so nothing is rolled over.
 */
function parseImfFixdate(value: string): number | undefined {
  const m = IMF_FIXDATE.exec(value);
  if (!m) return undefined;
  const month = (MONTH_NAMES as readonly string[]).indexOf(m[3]);
  if (month < 0 || !(DAY_NAMES as readonly string[]).includes(m[1])) return undefined;
  const day = Number(m[2]);
  const year = Number(m[4]);
  const hour = Number(m[5]);
  const minute = Number(m[6]);
  const second = Number(m[7]);
  const at = Date.UTC(year, month, day, hour, minute, second);
  if (Number.isNaN(at)) return undefined;
  const back = new Date(at);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month ||
    back.getUTCDate() !== day ||
    back.getUTCHours() !== hour ||
    back.getUTCMinutes() !== minute ||
    back.getUTCSeconds() !== second ||
    DAY_NAMES[back.getUTCDay()] !== m[1]
  ) {
    return undefined;
  }
  return at;
}

export function isRetryableStatus(status: number | undefined): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** Node error codes of a failure with no HTTP response that may be gone a moment later. */
const CONNECTION_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ECONNABORTED',
  'ERR_NETWORK',
]);

function errorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (err as { cause?: unknown }).cause;
  const inner = cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : undefined;
  return typeof inner === 'string' ? inner : undefined;
}

/** A connection-level failure (no HTTP response). TLS/certificate failures are not in the list. */
export function isConnectionError(err: unknown): boolean {
  const code = errorCode(err);
  return code !== undefined && CONNECTION_CODES.has(code);
}

/**
 * Classify a failed GET attempt. Returns undefined when it must not be retried (a user
 * cancellation included). Never throws.
 */
export function classifyFailure(err: unknown, signal?: AbortSignal, nowMs: number = Date.now()): RetryCause | undefined {
  try {
    if (signal?.aborted || axios.isCancel(err) || errorCode(err) === 'ERR_CANCELED') return undefined;
    if (err instanceof APIError) {
      if (!isRetryableStatus(err.statusCode)) return undefined;
      return { kind: 'status', status: err.statusCode as number, retryAfterMs: parseRetryAfter(err.headers?.['retry-after'], nowMs) };
    }
    // Any other SDK error (401/403/409/429, SmartOTP, ...) is a real answer from the server.
    if (err instanceof SSIError) return undefined;
    if (isTimeoutError(err)) return { kind: 'timeout', status: 0 };
    return isConnectionError(err) ? { kind: 'connection', status: 0 } : undefined;
  } catch {
    return undefined; // fail closed
  }
}

/**
 * `Retry-After` in ms, clamped to 10 s. undefined when absent or bad (zero, negative, past, above
 * one day, not whole seconds, or not a valid IMF-fixdate HTTP-date: an impossible calendar day or
 * a wrong weekday name counts as bad), in which case the backoff is used.
 */
export function parseRetryAfter(raw: unknown, nowMs: number = Date.now()): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (value === '' || value.length > 64) return undefined;
  let seconds: number;
  if (/^\d+$/.test(value)) {
    if (value.length > 10) return undefined;
    seconds = parseInt(value, 10);
  } else if (IMF_FIXDATE.test(value)) {
    const at = parseImfFixdate(value);
    if (at === undefined) return undefined;
    const deltaMs = at - nowMs;
    if (deltaMs <= 0 || deltaMs / 1000 > IGNORE_RETRY_AFTER_ABOVE_S) return undefined;
    seconds = Math.ceil(deltaMs / 1000);
  } else {
    return undefined;
  }
  if (seconds <= 0 || seconds > IGNORE_RETRY_AFTER_ABOVE_S) return undefined;
  return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
}

/**
 * Backoff for a 502/503/504 or connection retry: `min(5s, 500ms * 2^(retry-1))` plus up to 25%
 * jitter, never above 5s. `retryNumber` starts at 1; the exponent is bounded before the power so a
 * huge count cannot overflow. `jitter01` is in [0, 1] (not a security value).
 */
export function backoffMs(retryNumber: number, jitter01: number): number {
  const n = Number.isFinite(retryNumber) ? retryNumber : 1;
  const exponent = Math.min(Math.max(n - 1, 0), MAX_EXPONENT);
  const step = Math.min(MAX_STEP_DELAY_MS, BASE_DELAY_MS * 2 ** exponent);
  const j = Number.isNaN(jitter01) ? 0 : Math.min(1, Math.max(0, jitter01));
  return Math.min(MAX_STEP_DELAY_MS, step + Math.floor(step * JITTER_FRACTION * j));
}

/** Wait before replaying after a timeout: the existing `retryDelayMs * 2^(retry-1)`, now capped per step. */
export function timeoutBackoffMs(retryDelayMs: number, timeoutRetryNumber: number): number {
  if (!Number.isFinite(retryDelayMs) || retryDelayMs <= 0) return 0;
  const n = Number.isFinite(timeoutRetryNumber) ? timeoutRetryNumber : 1;
  const exponent = Math.min(Math.max(n - 1, 0), MAX_EXPONENT);
  return Math.min(MAX_STEP_DELAY_MS, retryDelayMs * 2 ** exponent);
}

/**
 * Retry bookkeeping for ONE logical request. It is shared across the 429 wait loop, so the limit
 * covers the whole request, while a 429 wait itself is never counted here. Not shared between
 * requests.
 */
export class RetryBudget {
  readonly maxTotal: number;
  private readonly maxTimeouts: number;
  private used = 0;
  private timeouts = 0;
  private waitedMs = 0;

  /**
   * @param maxGetRetries `Config.maxGetRetries`: total retries (timeout + 502/503/504 + connection).
   * @param maxTimeoutRetries `Config.maxRetries`: the older cap on timeout retries (still applies).
   */
  constructor(
    maxGetRetries: number,
    maxTimeoutRetries: number,
    private readonly retryDelayMs: number,
    private readonly jitter: () => number = Math.random,
  ) {
    const total = Number.isFinite(maxGetRetries) ? maxGetRetries : 0;
    this.maxTotal = Math.min(Math.max(Math.trunc(total), 0), MAX_ALLOWED_GET_RETRIES);
    const timeouts = Number.isFinite(maxTimeoutRetries) ? Math.max(Math.trunc(maxTimeoutRetries), 0) : 0;
    this.maxTimeouts = Math.min(timeouts, this.maxTotal);
  }

  get retriesUsed(): number {
    return this.used;
  }

  get totalWaitedMs(): number {
    return this.waitedMs;
  }

  /** Take one retry and return the wait in ms, or undefined when none is left. */
  take(cause: RetryCause): number | undefined {
    if (this.used >= this.maxTotal) return undefined;
    if (cause.kind === 'timeout' && this.timeouts >= this.maxTimeouts) return undefined;
    const remaining = MAX_TOTAL_DELAY_MS - this.waitedMs;
    if (remaining <= 0) return undefined;
    const retryNumber = this.used + 1;
    let wait =
      cause.kind === 'timeout'
        ? timeoutBackoffMs(this.retryDelayMs, this.timeouts + 1)
        : (cause.retryAfterMs ?? backoffMs(retryNumber, this.jitter()));
    wait = Math.min(Math.max(wait, 0), remaining);
    this.used++;
    if (cause.kind === 'timeout') this.timeouts++;
    this.waitedMs += wait;
    return wait;
  }
}

export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface RetryHooks {
  signal?: AbortSignal;
  /** Wait that ends early (and clears its timer) when `signal` aborts. Tests inject a fake. */
  sleep?: SleepFn;
  /** Called before each replay so it passes through the SDK rate limiter. */
  acquire?: () => Promise<void>;
  /** Called per retry with `retry n/N after HTTP 503: waiting X ms` (no URL, header or token). */
  log?: (message: string) => void;
}

function describe(cause: RetryCause): string {
  if (cause.kind === 'status') return `HTTP ${cause.status}`;
  return cause.kind === 'timeout' ? 'timeout' : 'connection error';
}

/**
 * Run `run`, replaying it while it fails with a retryable cause and the budget lasts. Nothing is
 * held while waiting. The error of the LAST attempt is rethrown unchanged when the budget is gone.
 * Each replay calls `run` again, so it builds a new request (current token and headers).
 */
export async function withGetRetry<T>(run: () => Promise<T>, budget: RetryBudget, hooks: RetryHooks = {}): Promise<T> {
  const sleep = hooks.sleep ?? abortableSleep;
  for (;;) {
    try {
      return await run();
    } catch (err) {
      const cause = classifyFailure(err, hooks.signal);
      if (!cause) throw err;
      const wait = budget.take(cause);
      if (wait === undefined) throw err;
      hooks.log?.(`GET retry ${budget.retriesUsed}/${budget.maxTotal} after ${describe(cause)}: waiting ${wait} ms`);
      await sleep(wait, hooks.signal);
      if (hooks.signal?.aborted) throw new axios.CanceledError('canceled');
      if (hooks.acquire) await hooks.acquire();
      if (hooks.signal?.aborted) throw new axios.CanceledError('canceled');
    }
  }
}
