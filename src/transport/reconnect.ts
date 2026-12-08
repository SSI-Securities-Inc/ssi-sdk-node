import {
  WS_RATE_LIMIT_BACKOFF_MS,
  WS_RATE_LIMIT_MAX_WAIT_MS,
  WS_RECONNECT_MAX_DELAY_MS,
  WS_TOKEN_REFRESH_MAX_WAIT_MS,
  WS_TOKEN_REFRESH_MIN_INTERVAL_MS,
} from '../constants.js';
import { createLogger, type Logger } from '../utils/logger.js';
import type { Frame } from './dispatch.js';

export type ConnectionState = 'connected' | 'reconnected' | 'disconnected' | 'failed';

/**
 * A reconnect does not replay: the server does not resume a session, so messages published
 * while the socket was down can be lost; the SDK only subscribes to the same topics again.
 */
export interface ConnectionEvent {
  state: ConnectionState;
  reconnectCount: number;
  error?: Error;
}

export type ConnectionListener = (event: ConnectionEvent) => void;

export const RejectionKind = {
  AUTH: 'auth',
  RATE_LIMITED: 'rate_limited',
  TRANSIENT: 'transient',
} as const;
export type RejectionKind = (typeof RejectionKind)[keyof typeof RejectionKind];

const MIN_DELAY_MS = 50;
/** 2 ** 30 is already far above any cap; a larger exponent adds nothing and risks Infinity. */
const MAX_BACKOFF_EXPONENT = 30;

/** Exponential backoff in ms with jitter (`jitter` 0..1 picks where in [50%, 100%] to land). */
export function backoffDelay(
  attempt: number,
  baseMs: number,
  capMs: number = WS_RECONNECT_MAX_DELAY_MS,
  jitter: number = Math.random(),
): number {
  // The exponent is bounded and every input made finite first, so the result is never NaN (e.g.
  // a base of 0 times an infinite power) or Infinity, whatever the attempt count or config.
  const steps = Number(attempt);
  const power = Number.isNaN(steps) ? 0 : Math.min(Math.max(steps, 0), MAX_BACKOFF_EXPONENT);
  const base = Number.isNaN(baseMs) ? 0 : Math.max(baseMs, 0);
  const cap = Number.isFinite(capMs) ? capMs : WS_RECONNECT_MAX_DELAY_MS;
  const exp = Math.min(cap, base * 2 ** power);
  const j = Number.isNaN(jitter) ? 0.5 : Math.min(1, Math.max(0, jitter));
  return Math.max(MIN_DELAY_MS, exp * (0.5 + 0.5 * j));
}

export interface Rejection {
  kind: RejectionKind;
  code: number | null;
  /**
   * Milliseconds, converted from seconds in `retryAfter` / `retry_after`. The server does not
   * send either key in its refusal frame, so in practice this is `null` and the default wait
   * applies (`rateLimitWait` for a 429). The keys are still read in case a gateway or a later
   * server version adds them. Always `null` or a finite number in [0, `WS_RATE_LIMIT_MAX_WAIT_MS`]:
   * a negative, NaN or infinite value counts as missing, and a larger finite value is capped.
   */
  retryAfterMs: number | null;
}

/**
 * Classify a `{code, msg}` frame the server sends before closing a socket. `retryAfter` is tried
 * first, then `retry_after`; a value that is negative, NaN or infinite is skipped like a missing
 * one. A finite value is capped (in seconds, before the conversion) at `WS_RATE_LIMIT_MAX_WAIT_MS`,
 * so a huge one such as 1e308 gives the ceiling instead of `Infinity` ms.
 */
export function classifyRejection(message: Frame): Rejection {
  const parsed = Number.parseInt(String(message.code), 10);
  const code = Number.isNaN(parsed) ? null : parsed;
  let retryAfterMs: number | null = null;
  for (const key of ['retryAfter', 'retry_after']) {
    if (key in message) {
      const value = Number(message[key]);
      if (Number.isFinite(value) && value >= 0) {
        retryAfterMs = Math.round(Math.min(value, WS_RATE_LIMIT_MAX_WAIT_MS / 1000) * 1000);
        break;
      }
    }
  }
  let kind: RejectionKind = RejectionKind.TRANSIENT;
  if (code === 401 || code === 403) kind = RejectionKind.AUTH;
  else if (code === 429) kind = RejectionKind.RATE_LIMITED;
  return { kind, code, retryAfterMs };
}

/**
 * How long (ms) to wait after a 429: the server's retryAfter (ms in) clamped to
 * [`WS_RATE_LIMIT_BACKOFF_MS`, `WS_RATE_LIMIT_MAX_WAIT_MS`] (30 s to 3 min). `null`, NaN, a
 * negative or an infinite value counts as missing and gives the floor. The ceiling keeps a huge
 * retryAfter from stalling the stream for days or going over the `setTimeout` limit of
 * 2147483647 ms (Node then fires after 1 ms and the reconnect loop would spin).
 */
export function rateLimitWait(retryAfterMs: number | null): number {
  if (retryAfterMs === null || !Number.isFinite(retryAfterMs) || retryAfterMs < 0) {
    return WS_RATE_LIMIT_BACKOFF_MS;
  }
  return Math.min(WS_RATE_LIMIT_MAX_WAIT_MS, Math.max(WS_RATE_LIMIT_BACKOFF_MS, retryAfterMs));
}

/**
 * Milliseconds until the token should be renewed (0 when that moment has passed); `null` when its
 * expiry is unknown: 0, negative, NaN, infinite, or so large that it is infinite in milliseconds
 * (such as `Number.MAX_VALUE`). The result is always `null` or a finite number >= 0.
 */
export function msUntilRefresh(
  expiresAtSeconds: number,
  nowMs: number,
  leadMs: number,
): number | null {
  if (!Number.isFinite(expiresAtSeconds) || expiresAtSeconds <= 0) return null;
  const ms = expiresAtSeconds * 1000 - leadMs - nowMs;
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, ms);
}

/** One wait of the token-refresh timer; see `refreshWait`. */
export interface RefreshWait {
  /** How long to wait, in ms: a finite number in [0, `WS_TOKEN_REFRESH_MAX_WAIT_MS`]. */
  waitMs: number;
  /**
   * `true`: when the wait ends, re-open the socket with a fresh token. `false`: the expiry is further
   * away than `WS_TOKEN_REFRESH_MAX_WAIT_MS`, so only work the wait out again (no reconnect).
   */
  due: boolean;
}

/**
 * How long the stream waits before it next looks at the token expiry; `null` when the expiry is
 * unknown (see `msUntilRefresh`): no proactive refresh. The wait is capped at
 * `WS_TOKEN_REFRESH_MAX_WAIT_MS` (24 h) so it never reaches the `setTimeout` limit of 2147483647 ms
 * (Node then fires after 1 ms and the stream would reconnect in a tight loop).
 */
export function refreshWait(
  expiresAtSeconds: number,
  nowMs: number,
  leadMs: number,
): RefreshWait | null {
  const ms = msUntilRefresh(expiresAtSeconds, nowMs, leadMs);
  if (ms === null) return null;
  if (ms > WS_TOKEN_REFRESH_MAX_WAIT_MS) return { waitMs: WS_TOKEN_REFRESH_MAX_WAIT_MS, due: false };
  return { waitMs: ms, due: true };
}

/**
 * Extra milliseconds to hold a proactive token refresh so two of them in a row are at least
 * `minIntervalMs` (default `WS_TOKEN_REFRESH_MIN_INTERVAL_MS`, 30 s) apart on a monotonic clock.
 * `lastRefreshMs` is when the previous proactive refresh was made; `null` (none yet since connect)
 * gives 0. Never throws and always returns a finite number in [0, minIntervalMs]: a value that is
 * NaN or infinite, or a clock that went backwards, gives the whole interval (fail safe: hold, but
 * never longer than the interval), so the result is always safe for `setTimeout`.
 */
export function refreshGapWait(
  lastRefreshMs: number | null,
  nowMs: number,
  minIntervalMs: number = WS_TOKEN_REFRESH_MIN_INTERVAL_MS,
): number {
  const interval =
    Number.isFinite(minIntervalMs) && minIntervalMs >= 0 ? minIntervalMs : WS_TOKEN_REFRESH_MIN_INTERVAL_MS;
  if (lastRefreshMs === null) return 0;
  if (!Number.isFinite(lastRefreshMs) || !Number.isFinite(nowMs)) return interval;
  const elapsed = nowMs - lastRefreshMs;
  if (!Number.isFinite(elapsed) || elapsed < 0) return interval;
  return Math.min(interval, Math.max(0, interval - elapsed));
}

/**
 * At most this many topics are sent again after a reconnect: the server allows 100 per connection
 * (`MaxSubscriptionsPerConnection`, counted over all channels together).
 */
const REPLAY_CAP = 100;

const log = createLogger('ssi-sdk.reconnect');

/** A channel in the book: the spelling seen first, and its topics keyed by lower-case. */
interface BookChannel {
  name: string;
  topics: Map<string, string>;
}

/**
 * What the socket is subscribed to, per channel, so a reconnect can subscribe again.
 *
 * Channels and topics are matched ignoring letter case (the server does the same) and keep the
 * spelling seen first. An unsubscribe without topics clears the whole channel. The book does not
 * expand a topic list (`a;b`) into single topics.
 *
 * The replay-cap warning goes to the logger given at construction: a `Logger`, or a log level
 * text such as `config.logLevel` (then a logger named `ssi-sdk.reconnect` is made at that
 * level, so `logLevel=error` silences the warning like every other SDK log line). Without it
 * the book keeps the module logger at its default level.
 */
export class SubscriptionBook {
  private readonly channels = new Map<string, BookChannel>();
  private readonly log: Logger;

  constructor(logger?: Logger | string) {
    this.log = typeof logger === 'string' ? createLogger('ssi-sdk.reconnect', logger) : (logger ?? log);
  }

  record(request: Frame): void {
    const method = String(request.method ?? '').toLowerCase();
    const channel = request.channel;
    const topics = request.topics;
    if ((method !== 'subscribe' && method !== 'unsubscribe') || typeof channel !== 'string') return;
    const key = channel.toLowerCase();
    if (method === 'unsubscribe' && (topics === undefined || topics === null)) {
      this.channels.delete(key);
      return;
    }
    if (!Array.isArray(topics)) return;
    if (method === 'unsubscribe' && topics.length === 0) {
      this.channels.delete(key);
      return;
    }
    const entry = this.channels.get(key) ?? { name: channel, topics: new Map<string, string>() };
    for (const topic of topics) {
      const text = String(topic);
      const topicKey = text.toLowerCase();
      if (method === 'subscribe') {
        if (!entry.topics.has(topicKey)) entry.topics.set(topicKey, text);
      } else {
        entry.topics.delete(topicKey);
      }
    }
    if (entry.topics.size === 0) this.channels.delete(key);
    else this.channels.set(key, entry);
  }

  /** The requests to send again; at most `REPLAY_CAP` topics in total, in the order they were added. */
  requests(): Frame[] {
    const result: Frame[] = [];
    let remembered = 0;
    let room = REPLAY_CAP;
    for (const { name, topics } of this.channels.values()) {
      remembered += topics.size;
      if (room <= 0) continue;
      const send = [...topics.values()].slice(0, room);
      room -= send.length;
      result.push({ method: 'subscribe', channel: name, topics: send });
    }
    if (remembered > REPLAY_CAP) {
      // Counts only: topics can carry an account number.
      this.log.warn(`Remembered ${remembered} subscriptions; sending only the first ${REPLAY_CAP} again (server limit)`);
    }
    return result;
  }

  clear(): void {
    this.channels.clear();
  }
}
