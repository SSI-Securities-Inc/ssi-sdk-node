import {
  WS_KEY_CHANNEL,
  WS_MAX_FRAME_BYTES,
  WS_ROUTE_ACK,
  WS_ROUTE_ERROR,
  WS_ROUTE_ID,
  WS_ROUTE_LIST_SUBSCRIPTION,
} from '../constants.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ssi-sdk.dispatch');

export type Frame = Record<string, unknown>;

function isObject(value: unknown): value is Frame {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Parse a raw frame; `null` when it is not a JSON object. Only the size is logged. */
export function decodeMessage(raw: string | Buffer | ArrayBuffer | Buffer[]): Frame | null {
  let text: string;
  if (typeof raw === 'string') text = raw;
  else if (Array.isArray(raw)) text = Buffer.concat(raw).toString('utf8');
  else if (raw instanceof ArrayBuffer) text = Buffer.from(raw).toString('utf8');
  else text = raw.toString('utf8');
  try {
    const parsed: unknown = JSON.parse(text);
    if (isObject(parsed)) return parsed;
    log.debug(`Dropped a non-object frame (${text.length} chars)`);
  } catch {
    log.debug(`Dropped a non-JSON frame (${text.length} chars)`);
  }
  return null;
}

/** An answer to a request: has `method` and `status` but no `topic`. */
export function isAck(message: Frame): boolean {
  return 'method' in message && 'status' in message && !('topic' in message);
}

/** The handler routes a frame goes to (a channel name, or an `@...` pseudo route). */
export function routesOf(message: Frame): string[] {
  const channel = message[WS_KEY_CHANNEL];
  if (typeof channel === 'string' && channel !== '') {
    return isAck(message) ? [channel, WS_ROUTE_ACK] : [channel];
  }
  if ('id' in message) return [WS_ROUTE_ID];
  if ('code' in message && ('msg' in message || 'message' in message)) return [WS_ROUTE_ERROR];
  if (!('topic' in message) && ('trading' in message || 'data' in message)) {
    return [WS_ROUTE_LIST_SUBSCRIPTION];
  }
  if (isAck(message)) return [WS_ROUTE_ACK];
  return [];
}

const ACK_REJECTED_LIMIT = 'Rejected (subscription limit reached)';
// The limit category is last so an error ack keeps the category it always got.
const ACK_CATEGORIES = ['Denied (account)', 'Denied (scope)', 'Invalid', ACK_REJECTED_LIMIT] as const;

/** A category for a failed ack (never the server text), for logs. `null` when not a failed ack. */
export function ackErrorCategory(message: Frame): string | null {
  if (!isAck(message) || String(message.status).toLowerCase() !== 'error') return null;
  const text = String(message.message || '').toLowerCase();
  for (const category of ACK_CATEGORIES) {
    if (text.includes(category.toLowerCase())) return category;
  }
  return 'error';
}

/** Lower-case ASCII letters only, so string offsets stay the same as in the original. */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/**
 * For an `ok` ack that still refused part of the request (its message carries Invalid / Denied /
 * Rejected sections, e.g. `Subscribed to 3 topic(s). Rejected (subscription limit reached): 2
 * topic(s)`), a short summary of categories and counts such as `Invalid x2, Rejected (subscription
 * limit reached) x1 (total 3)`; `null` when nothing was refused or the frame is not an `ok` ack.
 * The summary never contains the server text or a topic name (order/portfolio topics carry an
 * account number), so it is safe to log.
 */
export function ackPartialRejection(message: Frame): string | null {
  if (!isAck(message) || String(message.status).toLowerCase() !== 'ok') return null;
  const text = message.message;
  if (typeof text !== 'string' || text === '') return null;

  // Sections look like ". <category>: <detail>"; find where each one starts.
  const lower = asciiLower(text);
  const starts: { category: string; start: number; detail: number }[] = [];
  for (const category of ACK_CATEGORIES) {
    const marker = `. ${asciiLower(category)}:`;
    const at = lower.indexOf(marker);
    if (at >= 0) starts.push({ category, start: at, detail: at + marker.length });
  }
  if (starts.length === 0) return null;
  starts.sort((a, b) => a.start - b.start);

  const parts: string[] = [];
  let total = 0;
  starts.forEach((section, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].start : text.length;
    const detail = text.slice(section.detail, end).trim();
    let count: number;
    if (section.category === ACK_REJECTED_LIMIT) {
      // "<n> topic(s)": read only the leading number (at most 9 digits).
      const digits = /^\d{1,9}/.exec(detail);
      const n = digits ? Number(digits[0]) : 0;
      count = n > 0 ? n : 1;
    } else {
      count = Math.max(1, detail.split(',').filter((entry) => entry.trim() !== '').length);
    }
    total += count;
    parts.push(`${section.category} x${count}`);
  });
  return `${parts.join(', ')} (total ${total})`;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** Split a request whose JSON is bigger than `maxBytes` into several, chunking `topics`. */
export function splitRequest(data: Frame, maxBytes: number = WS_MAX_FRAME_BYTES): Frame[] {
  const topics = data.topics;
  if (!Array.isArray(topics) || jsonBytes(data) <= maxBytes) return [data];
  const parts: Frame[] = [];
  let chunk: unknown[] = [];
  for (const topic of topics) {
    if (chunk.length > 0 && jsonBytes({ ...data, topics: [...chunk, topic] }) > maxBytes) {
      parts.push({ ...data, topics: chunk });
      chunk = [];
    }
    chunk.push(topic);
  }
  if (chunk.length > 0) parts.push({ ...data, topics: chunk });
  return parts;
}

/** Split a LIST_SUBSCRIPTION reply `{trading: 'a;b', data: 'x;y'}` into topic lists. */
export function splitSubscriptions(message: Frame): { trading: string[]; data: string[] } {
  const split = (value: unknown): string[] =>
    typeof value === 'string' ? value.split(';').filter((part) => part !== '') : [];
  return { trading: split(message.trading), data: split(message.data) };
}
