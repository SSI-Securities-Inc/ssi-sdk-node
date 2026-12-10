/**
 * What the server said when it closed a WebSocket: the close code and a short reason.
 *
 * The reason text is NOT a contract: the server may change or drop it, so use it for humans
 * (logs, support tickets) and never branch on it. It is untrusted input, so it is cleaned and cut
 * before it is stored, logged or put in an error.
 */
import type { Logger } from '../utils/logger.js';

/** Most characters (UTF-16 code units) of a reason that are kept. */
export const MAX_CLOSE_REASON_CHARS = 120;
/** Most UTF-8 bytes of a reason that are kept (a close frame holds at most 123 bytes of reason). */
export const MAX_CLOSE_REASON_BYTES = 123;
/** Code reported when the socket dropped without a close frame (RFC 6455, local use only). */
export const ABNORMAL_CLOSURE = 1006;

export interface CloseInfo {
  /** WebSocket close code (1000 normal, 1008 policy, 1011 server error, 1006 dropped, 0 unknown). */
  readonly code: number;
  /** Short reason from the server: at most 120 characters / 123 bytes, control characters removed. */
  readonly reason: string;
}

// Control (incl. \r \n \u0085), format (bidi overrides, zero-width), line/paragraph separators and
// lone surrogates: all can forge log lines or hide text.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** Make a reason safe to store and log: no control characters, trimmed, cut on a character edge. */
export function cleanReason(reason: unknown): string {
  if (typeof reason !== 'string' || reason === '') return '';
  const text = reason.replace(UNSAFE, '').trim();
  let out = '';
  let units = 0;
  let bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (units + char.length > MAX_CLOSE_REASON_CHARS || bytes + size > MAX_CLOSE_REASON_BYTES) break;
    out += char;
    units += char.length;
    bytes += size;
  }
  return out.trimEnd();
}

/** Build a `CloseInfo`; the reason is never `undefined`, an unusable code becomes 0. */
export function makeCloseInfo(code: unknown, reason?: unknown): CloseInfo {
  const safeCode = typeof code === 'number' && Number.isInteger(code) && code >= 0 ? code : 0;
  return Object.freeze({ code: safeCode, reason: cleanReason(reason) });
}

/** What a connection reported, made safe (a custom connection may pass anything); none = a drop, 1006. */
export function normalizeClose(info?: CloseInfo | null): CloseInfo {
  return info === undefined || info === null
    ? makeCloseInfo(ABNORMAL_CLOSURE)
    : makeCloseInfo(info.code, info.reason);
}

/** `code 1008, reason "Token revoked"` (only the code when the reason is empty). */
export function describeClose(info: CloseInfo): string {
  return info.reason === '' ? `code ${info.code}` : `code ${info.code}, reason "${info.reason}"`;
}

/** 1000 and 1001 are normal ends (info); every other code is worth a warning. */
export function logClose(log: Logger, what: string, info: CloseInfo): void {
  const line = `${what} (${describeClose(info)})`;
  if (info.code === 1000 || info.code === 1001) log.info(line);
  else log.warn(line);
}

/** Call the user's `onClose`; a throwing (or rejecting) callback never reaches the SDK. */
export function notifyClose(
  log: Logger,
  callback: ((info: CloseInfo) => void) | null | undefined,
  info: CloseInfo,
): void {
  if (!callback) return;
  const failed = (error: unknown): void =>
    log.debug(`Error in the onClose handler: ${error instanceof Error ? error.name : typeof error}`);
  try {
    const result: unknown = callback(info);
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(failed);
    }
  } catch (error) {
    failed(error);
  }
}
