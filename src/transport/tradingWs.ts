/**
 * Client for the trading WebSocket (`/ws/v3/trading`). Open it with `asyncTradingWs(auth)`.
 *
 * - A command that times out is never retried: it may already have been accepted. Reconcile via
 *   the `order.<account>` event stream or `query.orderBook`.
 * - Every command frame is sent once. A refused signature (401006/401008/401013) fails the call at
 *   once with the server's code and nothing is re-sent, in every signature mode. `auto` (the
 *   default) signs hex, the form the server verifies.
 * - Only `wss://`. The bearer token goes in the header; params, signatures, tokens and account
 *   numbers are never logged.
 * - The server accepts the socket (HTTP 101) and refuses afterwards with a `{code, msg}` frame,
 *   so `connect()` waits a short grace period for it.
 */
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import {
  AUTH_SCHEME_BEARER,
  DEFAULT_USER_AGENT,
  HEADER_AUTHORIZATION,
  HEADER_USER_AGENT,
} from '../constants.js';
import { TradingWSError, ValidationError, WebSocketError } from '../exceptions.js';
import { SubscribeAckResult, subscribeAckFromFrame } from '../models/tradingWsAck.js';
import { SignatureEncoding as WireEncoding, sign } from '../utils/crypto.js';
import { createLogger } from '../utils/logger.js';
import { sleep } from '../utils/retry.js';
import { CloseInfo, describeClose, logClose, normalizeClose, notifyClose } from './closeInfo.js';
import { Frame, decodeMessage } from './dispatch.js';
import { ConnectFn, WsConnection, connectWs, requireWss } from './websocketClient.js';

const log = createLogger('ssi-sdk.trading_ws');

/** `auto` (default) signs hex; `base64` / `hex` force that encoding. None of them ever re-sends. */
export type SignatureEncodingChoice = 'auto' | WireEncoding;

/** Methods the server requires a signature for (matched case-insensitively). */
export const MUTATING_METHODS: ReadonlySet<string> = new Set([
  'order.place',
  'order.amend',
  'order.cancel',
  'order.batchnew',
  'order.batchcancel',
  'fco.place',
  'fco.cancel',
]);

const SIGNATURE_CODES: ReadonlySet<string> = new Set(['401006', '401008', '401013']);

export interface TradingWSResponse {
  id: string;
  method: string;
  status: number;
  result: unknown;
  rateLimit: Record<string, unknown>;
  receivedTime?: number;
  /**
   * Server time spent on the command, in milliseconds. Like `receivedTime`, only present on the
   * direct reply to a command (not on pushes, acks or rejections); `undefined` when absent.
   */
  serverProcessingTime?: number;
}

function isObject(value: unknown): value is Frame {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function statusOf(frame: Frame, fallback: number): number {
  const parsed = Number.parseInt(String(frame.status ?? 200), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export function responseFromFrame(frame: Frame): TradingWSResponse {
  return {
    id: String(frame.id ?? ''),
    method: String(frame.method ?? ''),
    status: statusOf(frame, 200),
    result: frame.result,
    rateLimit: isObject(frame.rateLimit) ? frame.rateLimit : {},
    receivedTime: typeof frame.receivedTime === 'number' ? frame.receivedTime : undefined,
    serverProcessingTime:
      typeof frame.serverProcessingTime === 'number' && Number.isFinite(frame.serverProcessingTime)
        ? frame.serverProcessingTime
        : undefined,
  };
}

/** What a broadcast frame is about, decided by the prefix of its topic. */
export type TradingEventKind = 'order' | 'portfolio' | 'unknown';

/** The kind of a topic: `order.` / `portfolio.` prefix (case-insensitive), else `unknown`. */
export function tradingEventKindOf(topic: unknown): TradingEventKind {
  if (typeof topic !== 'string') return 'unknown';
  const lower = topic.toLowerCase();
  if (lower.startsWith('order.')) return 'order';
  if (lower.startsWith('portfolio.')) return 'portfolio';
  return 'unknown';
}

/**
 * A broadcast frame `{channel, topic, data}` (what `onEvent` receives). `data` is kept as
 * decoded, not interpreted. The topic carries an account number, so printing the event
 * (`console.log`, `util.inspect`, `String()`) shows only its kind.
 */
export class TradingEvent {
  readonly kind: TradingEventKind;

  constructor(
    readonly channel: string,
    readonly topic: string,
    readonly data: unknown,
  ) {
    this.kind = tradingEventKindOf(topic);
  }

  toString(): string {
    return `TradingEvent(${this.kind})`;
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

/**
 * The event in a broadcast frame, or `null` when `channel` or `topic` is missing or not a string.
 * Never throws; an unknown topic prefix gives kind `unknown`.
 */
export function tradingEventFromFrame(frame: unknown): TradingEvent | null {
  if (!isObject(frame)) return null;
  if (typeof frame.channel !== 'string' || typeof frame.topic !== 'string') return null;
  return new TradingEvent(frame.channel, frame.topic, frame.data);
}

/**
 * The text of one command frame. `params` is serialized once; the same text is signed and then
 * inserted as is.
 */
export function buildCommand(
  method: string,
  params: Record<string, unknown>,
  privateKey: string | null | undefined,
  requestId: string,
  timestampMs: number,
  encoding: WireEncoding = 'hex',
): string {
  if (!requestId) throw new WebSocketError('a command needs a non-empty id');
  const paramsText = JSON.stringify(params);
  let signaturePart = '';
  if (MUTATING_METHODS.has(method.toLowerCase())) {
    if (!privateKey) {
      throw new WebSocketError('private_key is required for trading commands that change state');
    }
    signaturePart = `,"signature":${JSON.stringify(sign(paramsText, privateKey, encoding))}`;
  }
  return (
    `{"id":${JSON.stringify(requestId)},"method":${JSON.stringify(method)},"params":${paramsText}` +
    `${signaturePart},"timestamp":${Math.trunc(timestampMs)}}`
  );
}

/**
 * Text added to a refused-signature error: how the command was signed and that it was not re-sent.
 * Names the encoding only; never the signature, the key or the params.
 */
function signatureHint(encoding: string): string {
  if (encoding === 'base64') {
    return (
      ' (signature rejected: signed as base64, not re-sent; the server verifies hex signatures: ' +
      "use signatureEncoding: 'auto' or 'hex')"
    );
  }
  return (
    ` (signature rejected: signed as ${encoding}, not re-sent; check that Config.privateKey is the ` +
    'key registered for this API key)'
  );
}

/**
 * A success frame, or throw `TradingWSError` for an error frame. The status and code are the
 * server's; for a refused signature (401006/401008/401013) `encodingHint` adds a short hint.
 */
export function unwrap(frame: Frame, encodingHint?: string | null): Frame {
  const error = frame.error;
  const status = statusOf(frame, 0);
  if (error || status >= 400) {
    const detail: Frame = isObject(error) ? error : {};
    const code = String(detail.code ?? '');
    let message = String(detail.message ?? '');
    if (encodingHint && SIGNATURE_CODES.has(code)) message += signatureHint(encodingHint);
    throw new TradingWSError(status, code, message);
  }
  return frame;
}

/** A post-upgrade refusal: `{code, msg}` with no `id`. */
export function isRejection(frame: Frame): boolean {
  return !('id' in frame) && 'code' in frame && ('msg' in frame || 'message' in frame);
}

export function rejectionError(frame: Frame): TradingWSError {
  const status = Number.parseInt(String(frame.code ?? 0), 10);
  const message = String(frame.msg ?? frame.message ?? '');
  return new TradingWSError(Number.isNaN(status) ? 0 : status, String(frame.code ?? ''), message);
}

type QueueItem = Frame | TradingWSError | null;

/** Longest wait a subscribe ack timeout may be (the largest delay `setTimeout` accepts). */
const MAX_ACK_TIMEOUT_MS = 2_147_483_647;

export interface SubscribeAckOptions {
  /**
   * Milliseconds to wait for the ack, counted from the moment this subscribe is sent (time spent
   * queued behind an earlier subscribe with ack is not counted). Default: `requestTimeoutMs`
   * (10000). Must be a finite number > 0.
   */
  timeoutMs?: number;
}

/** The one subscribe-with-ack currently waiting for its ack (the ack carries no `id`). */
interface AckWaiter {
  readonly method: string;
  readonly channel: string;
  settle(outcome: SubscribeAckResult | Error): void;
}

/** A minimal async FIFO: `get(timeoutMs)` resolves with the next item or rejects on timeout. */
export class AsyncQueue<T> {
  private readonly items: T[] = [];
  private waiter: ((item: T) => void) | null = null;

  push(item: T): void {
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter(item);
    } else {
      this.items.push(item);
    }
  }

  get(timeoutMs: number): Promise<T> {
    if (this.items.length > 0) return Promise.resolve(this.items.shift() as T);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error('timeout'));
      }, timeoutMs);
      this.waiter = (item) => {
        clearTimeout(timer);
        resolve(item);
      };
    });
  }
}

export interface TradingWSClientOptions {
  /** Milliseconds to wait for a response before giving up (no retry). Default 10000. */
  requestTimeoutMs?: number;
  /**
   * How signed commands are encoded. `auto` (default) signs hex, the form the server verifies;
   * `base64` / `hex` force one. In every mode a refused signature (401006/401008/401013) fails
   * the call at once with the server's code; the command is never re-sent.
   */
  signatureEncoding?: SignatureEncodingChoice;
  /** Milliseconds to wait for a post-upgrade rejection frame. Default 500. */
  handshakeGraceMs?: number;
  respectRateLimit?: boolean;
  /** Longest pause (ms) taken to wait out an exhausted rate limit. Default 2000. */
  maxRateLimitWaitMs?: number;
  /** Keep-alive interval in ms; `null` or 0 disables. Default 30000. */
  pingIntervalMs?: number | null;
  userAgent?: string;
  connectFn?: ConnectFn;
  clock?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

export type TokenSource = () => string | Promise<string>;

export class TradingWSClient {
  /** Handler for frames that carry no pending command id (events, acks, pongs). */
  onEvent: ((frame: Frame) => void | Promise<void>) | null = null;
  /**
   * Called once when the server closes the socket or it drops (code 1006 when there was no close
   * frame); not called when this client closes it (`close()`). Its errors never propagate. The
   * reason text is informational, not a contract.
   */
  onClose: ((info: CloseInfo) => void) | null = null;
  rateLimit: Record<string, unknown> = {};

  private readonly url: string;
  private readonly tokenProvider: TokenSource;
  private readonly privateKey: string | null;
  private readonly timeoutMs: number;
  /** Fixed for the life of the client: `auto` means hex and never switches. */
  private readonly encoding: WireEncoding;
  private readonly userAgent: string;
  private readonly graceMs: number;
  private readonly respectRateLimit: boolean;
  private readonly maxRateWaitMs: number;
  private readonly pingMs: number | null;
  private readonly connectFn: ConnectFn;
  private readonly clock: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private conn: WsConnection | null = null;
  private open = false;
  private rejectionError_: TradingWSError | null = null;
  private blockedUntil = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pending = new Map<string, AsyncQueue<QueueItem>>();
  private lastCloseValue: CloseInfo | null = null;
  /** The subscribe with ack that is waiting; at most one (they run one after another). */
  private ackWaiter: AckWaiter | null = null;
  /** Tail of the chain that runs subscribes with ack one at a time; never rejects. */
  private ackTail: Promise<void> = Promise.resolve();
  /** Why a queue was woken with `null`: the close the server sent (absent for our own close). */
  private readonly closedWith = new WeakMap<AsyncQueue<QueueItem>, CloseInfo>();

  constructor(
    url: string,
    tokenProvider: TokenSource,
    privateKey?: string | null,
    options: TradingWSClientOptions = {},
  ) {
    requireWss(url, 'trading_ws_url');
    this.url = url;
    this.tokenProvider = tokenProvider;
    this.privateKey = privateKey || null;
    this.timeoutMs = options.requestTimeoutMs ?? 10_000;
    const choice = options.signatureEncoding ?? 'auto';
    this.encoding = choice === 'auto' ? 'hex' : choice;
    this.userAgent = options.userAgent || DEFAULT_USER_AGENT;
    this.graceMs = options.handshakeGraceMs ?? 500;
    this.respectRateLimit = options.respectRateLimit ?? true;
    this.maxRateWaitMs = options.maxRateLimitWaitMs ?? 2_000;
    this.pingMs = options.pingIntervalMs === undefined ? 30_000 : options.pingIntervalMs;
    this.connectFn = options.connectFn ?? connectWs;
    this.clock = options.clock ?? Date.now;
    this.sleepFn = options.sleepFn ?? sleep;
  }

  get isConnected(): boolean {
    return this.conn !== null && this.open;
  }

  /** The last close the server (or a drop) caused; `null` before the first one and after `connect()`. */
  get lastCloseInfo(): CloseInfo | null {
    return this.lastCloseValue;
  }

  /** The refusal the server sent after the upgrade (401/403/429/500), if any. */
  get rejection(): TradingWSError | null {
    return this.rejectionError_;
  }

  /** Open the socket with the bearer token in the header. */
  async connect(): Promise<void> {
    if (this.conn !== null) return;
    const token = await this.tokenProvider();
    this.rejectionError_ = null;
    this.lastCloseValue = null;
    const conn = await this.connectFn(this.url, {
      headers: {
        [HEADER_AUTHORIZATION]: `${AUTH_SCHEME_BEARER}${token}`,
        [HEADER_USER_AGENT]: this.userAgent,
      },
      timeoutMs: this.timeoutMs,
    });
    this.conn = conn;
    this.open = true;
    conn.onMessage((raw) => void this.handleRaw(raw));
    conn.onClose((info) => {
      // `close()` detaches the socket first, so a close that arrives after it is our own doing.
      if (this.conn !== conn) {
        this.failPending(null);
        return;
      }
      this.open = false;
      const closeInfo = normalizeClose(info);
      this.lastCloseValue = closeInfo;
      this.failPending(null, closeInfo); // before any user code: a broken callback must not hang a command
      logClose(log, 'Trading WebSocket closed', closeInfo);
      notifyClose(log, this.onClose, closeInfo);
    });

    // The server accepts the socket (101) and refuses afterwards: give that frame time to show.
    let waited = 0;
    while (waited < this.graceMs && this.rejectionError_ === null && this.open) {
      await this.sleepFn(50);
      waited += 50;
    }
    if (this.rejectionError_ !== null) {
      const error = this.rejectionError_;
      await this.close();
      throw error;
    }
    if (this.pingMs && this.pingMs > 0) {
      this.pingTimer = setInterval(() => {
        this.ping().catch(() => this.stopPing());
      }, this.pingMs);
      this.pingTimer.unref?.();
    }
  }

  private stopPing(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  /** Close the socket and wake every waiter. */
  async close(): Promise<void> {
    this.stopPing();
    const conn = this.conn;
    this.conn = null;
    this.open = false;
    if (conn !== null) {
      try {
        conn.close();
      } catch {
        // already closed
      }
    }
    this.failPending(null);
  }

  private failPending(item: TradingWSError | null, closeInfo?: CloseInfo): void {
    for (const queue of this.pending.values()) {
      if (closeInfo !== undefined) this.closedWith.set(queue, closeInfo);
      queue.push(item);
    }
    this.pending.clear();
    const waiter = this.ackWaiter;
    if (waiter !== null) {
      if (item instanceof TradingWSError) {
        waiter.settle(item);
      } else {
        const detail = closeInfo === undefined ? '' : ` (${describeClose(closeInfo)})`;
        waiter.settle(new WebSocketError(`connection closed before the subscribe ack arrived${detail}`));
      }
    }
  }

  private newId(): string {
    for (;;) {
      const id = randomBytes(8).toString('hex');
      if (!this.pending.has(id)) return id;
    }
  }

  private async handleRaw(raw: string): Promise<void> {
    const frame = decodeMessage(raw);
    if (frame === null) return;
    if (isRejection(frame)) {
      this.rejectionError_ = rejectionError(frame);
      this.failPending(this.rejectionError_);
      return;
    }
    if (!('id' in frame) && this.ackWaiter !== null && this.takeAck(frame, this.ackWaiter)) return;
    const id = frame.id;
    const queue = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (queue !== undefined) {
      queue.push(frame);
    } else if (this.onEvent !== null) {
      try {
        await this.onEvent(frame);
      } catch {
        log.error('Error in the onEvent handler');
      }
    }
  }

  /**
   * Hand `frame` to the waiting subscribe if it is its ack (no `id`, same method and channel,
   * compared case-insensitively as the server does); an ack of any other method or channel is not
   * taken and goes to `onEvent` as before. Returns whether it was taken.
   */
  private takeAck(frame: Frame, waiter: AckWaiter): boolean {
    if (typeof frame.method !== 'string' || typeof frame.channel !== 'string') return false;
    if (frame.method.toLowerCase() !== waiter.method.toLowerCase()) return false;
    if (frame.channel.toLowerCase() !== waiter.channel.toLowerCase()) return false;
    const result = subscribeAckFromFrame(frame);
    if (result.rejected.length > 0) {
      // categories and counts only: the topic names carry account numbers and are never logged
      const summary = result.rejected.map((item) => `${item.category} x${item.count ?? '?'}`).join(', ');
      log.warn(`Trading WebSocket subscribe was refused in part (${summary})`);
    }
    if (result.unparsed === true) {
      // the dropped text may hold topic names: say only that something was not understood
      log.warn('Trading WebSocket subscribe ack had text the SDK did not recognise (dropped)');
    }
    // FAIL CLOSED: only the allowlisted status `ok` resolves; `error` and anything unknown throw
    if (result.status === 'ok') {
      waiter.settle(result);
    } else if (result.status === 'error') {
      // result.message is built by the SDK (never server text); if empty, a fixed text
      waiter.settle(new TradingWSError(0, 'SUBSCRIBE_ERROR', result.message || 'subscribe refused by the server'));
    } else {
      // the status is not known: the topics cannot be taken as subscribed; fixed text, no server text
      waiter.settle(new TradingWSError(0, 'SUBSCRIBE_ERROR', 'subscribe ack had an unrecognised status'));
    }
    return true;
  }

  /**
   * Send one command and return the queue that receives every frame carrying its id. Release it
   * with `forget`. A `null` item means the connection closed; a `TradingWSError` item means the
   * server refused the connection.
   */
  async requestStream(
    method: string,
    params: Record<string, unknown>,
  ): Promise<AsyncQueue<QueueItem>> {
    if (this.rejectionError_ !== null) throw this.rejectionError_;
    if (this.conn === null) throw new WebSocketError('not connected');
    if (this.respectRateLimit && this.blockedUntil > this.clock()) {
      await this.sleepFn(this.blockedUntil - this.clock());
    }
    const id = this.newId();
    const raw = buildCommand(method, params, this.privateKey, id, this.clock(), this.encoding);
    const queue = new AsyncQueue<QueueItem>();
    this.pending.set(id, queue);
    try {
      await this.conn.send(raw);
    } catch (error) {
      this.pending.delete(id);
      const name = error instanceof Error ? error.name : typeof error;
      throw new WebSocketError(`failed to send ${method}: ${name}`);
    }
    return queue;
  }

  forget(queue: AsyncQueue<QueueItem>): void {
    for (const [key, value] of [...this.pending.entries()]) {
      if (value === queue) this.pending.delete(key);
    }
  }

  /** The next frame of a command queue, as a response. A timeout is NOT retried. */
  async nextResponse(queue: AsyncQueue<QueueItem>, timeoutMs?: number): Promise<TradingWSResponse> {
    let item: QueueItem;
    try {
      item = await queue.get(timeoutMs || this.timeoutMs);
    } catch {
      throw new WebSocketError('timed out waiting for a response (not retried)');
    }
    if (item instanceof TradingWSError) throw item;
    if (item === null) {
      const closeInfo = this.closedWith.get(queue);
      const detail = closeInfo === undefined ? '' : ` (${describeClose(closeInfo)})`;
      throw new WebSocketError(`connection closed before the response arrived${detail}`);
    }
    const response = responseFromFrame(unwrap(item, this.encoding));
    this.noteRateLimit(response.rateLimit);
    return response;
  }

  private noteRateLimit(rateLimit: Record<string, unknown>): void {
    if (Object.keys(rateLimit).length === 0) return;
    this.rateLimit = rateLimit;
    if (rateLimit.remaining === 0) {
      const resetMs = Number(rateLimit.resetMs ?? 0) || 0;
      this.blockedUntil = this.clock() + Math.min(resetMs, this.maxRateWaitMs);
    }
  }

  /**
   * Send one command and return its first response frame (the ack). The frame is sent exactly once:
   * never retried, not on a timeout and not when the server refuses the signature (401006 /
   * 401008 / 401013 throw `TradingWSError` at once with the server's status and code).
   */
  async request(method: string, params: Record<string, unknown>): Promise<TradingWSResponse> {
    const queue = await this.requestStream(method, params);
    try {
      return await this.nextResponse(queue);
    } finally {
      this.forget(queue);
    }
  }

  /** Subscribe to topics (no `id`: the ack and events arrive on `onEvent`). */
  subscribe(channel: string, topics: string[]): Promise<void> {
    return this.sendFrame({ method: 'SUBSCRIBE', channel, topics: [...topics] });
  }

  /**
   * Subscribe and WAIT for the ack. The ack is a frame without `id` whose `method` and `channel`
   * match; it is consumed here (not delivered to `onEvent`). Resolves with the typed
   * `SubscribeAckResult`; a partial refusal is `status: 'ok'` with `partial: true` and the
   * categories in `rejected` (parsed from the message TEXT; names are dropped, never logged).
   *
   * - `status: 'error'` (every topic refused, wrong channel...) throws `TradingWSError` (status 0,
   *   `errorCode` `SUBSCRIBE_ERROR`; its text is the SDK-built summary, never server text; a fixed
   *   text when nothing was recognised).
   * - `status` is allowlisted to `ok` / `error` (trim, ASCII case-insensitive). Any other value
   *   (missing, not a string, empty, too long, control characters, `denied`...) is NOT taken as
   *   subscribed: it throws `TradingWSError` (`SUBSCRIBE_ERROR`, fixed text
   *   `subscribe ack had an unrecognised status`); the value is never echoed.
   * - `message` of the result is never the server text (it may hold topic names = account numbers):
   *   it is built from the recognised parts; unrecognised text is dropped and `unparsed: true` is set.
   * - KNOWN LIMIT (accepted): the ack has no `id`, so it is matched only by method + channel. An
   *   ack that arrives AFTER a timeout can be taken as the ack of the NEXT call on the same channel.
   *   After a timeout, wait and re-check the subscription state before subscribing the channel again.
   * - No ack within `timeoutMs` (default `requestTimeoutMs`) throws `WebSocketError`; the wait is
   *   released and the next call is not blocked. A late ack goes to `onEvent`.
   * - The socket closing (by the server or `close()`) while waiting throws `WebSocketError` with
   *   the close code and reason when known.
   * - Calls run ONE AT A TIME in call order (the ack has no `id`, so two cannot be told apart); a
   *   failure of one never blocks the next. A plain `subscribe()` has the same wire form and is
   *   not part of the queue: do not run it on the same channel at the same time.
   * - Never retried (a subscribe is not an order, but a repeat would double the ack).
   * - `channel` and `topics` must be non-empty strings (`ValidationError`, nothing is sent).
   */
  async subscribeWithAck(
    channel: string,
    topics: readonly string[],
    options: SubscribeAckOptions = {},
  ): Promise<SubscribeAckResult> {
    if (typeof channel !== 'string' || channel.trim() === '') {
      throw new ValidationError('channel must be a non-empty string');
    }
    if (!Array.isArray(topics) || topics.length === 0 || topics.some((t) => typeof t !== 'string' || t === '')) {
      throw new ValidationError('topics must be a non-empty list of non-empty strings');
    }
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_ACK_TIMEOUT_MS) {
      throw new ValidationError('timeoutMs must be a number greater than 0');
    }
    const list = [...topics];
    const run = this.ackTail.then(() => this.subscribeAckOnce(channel, list, timeoutMs));
    this.ackTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private subscribeAckOnce(channel: string, topics: string[], timeoutMs: number): Promise<SubscribeAckResult> {
    if (this.rejectionError_ !== null) return Promise.reject(this.rejectionError_);
    if (this.conn === null || !this.open) return Promise.reject(new WebSocketError('not connected'));
    return new Promise<SubscribeAckResult>((resolve, reject) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const waiter: AckWaiter = {
        method: 'SUBSCRIBE',
        channel,
        settle: (outcome) => {
          if (done) return;
          done = true;
          if (this.ackWaiter === waiter) this.ackWaiter = null;
          if (timer !== null) clearTimeout(timer);
          timer = null;
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        },
      };
      this.ackWaiter = waiter; // before the send: the ack may come back at once
      timer = setTimeout(() => {
        log.warn('Trading WebSocket subscribe ack timed out (not retried)');
        waiter.settle(new WebSocketError('timed out waiting for the subscribe ack (not retried)'));
      }, timeoutMs);
      this.sendFrame({ method: waiter.method, channel, topics }).catch((error: unknown) => {
        waiter.settle(error instanceof Error ? error : new WebSocketError('failed to send'));
      });
    });
  }

  unsubscribe(channel: string, topics: string[]): Promise<void> {
    return this.sendFrame({ method: 'UNSUBSCRIBE', channel, topics: [...topics] });
  }

  ping(): Promise<void> {
    return this.sendFrame({ method: 'PING_PONG' });
  }

  private async sendFrame(frame: Frame): Promise<void> {
    if (this.conn === null) throw new WebSocketError('not connected');
    try {
      await this.conn.send(JSON.stringify(frame));
    } catch (error) {
      const name = error instanceof Error ? error.name : typeof error;
      throw new WebSocketError(`failed to send: ${name}`);
    }
  }
}
