/**
 * The ack the Trading WS sends for a `SUBSCRIBE` (a frame `{method, channel, status, message}`
 * with no `id`), and the text analysis the SDK does on its `message`.
 *
 * Everything here works on the TEXT of `message`: the server gives no structured field for the
 * topics it refused, so the parse is best effort and may stop matching if the wording changes.
 *
 * The server writes the names of the refused topics (they carry an account number) into `message`
 * for `Invalid`, `Denied (scope)` and `Denied (account)`, and only a count for
 * `Rejected (subscription limit reached)`. FAIL CLOSED: the server text is NEVER handed to the
 * caller. The `message` of a result is a summary the SDK builds from the parts it recognised (fixed
 * wording plus numbers); any text it does not recognise is dropped and flagged with `unparsed`.
 * So a change of the server wording can make the result poorer, never leak a topic name.
 */

/** Longest `message` (UTF-16 code units) kept in a result or error. */
export const MAX_ACK_MESSAGE_CHARS = 200;

/** The refusal categories the server writes after the summary of an ack. */
export type SubscribeRejectCategory =
  | 'Invalid'
  | 'Denied (scope)'
  | 'Denied (account)'
  | 'Rejected (subscription limit reached)';

export const SUBSCRIBE_REJECT_CATEGORIES: readonly SubscribeRejectCategory[] = [
  'Invalid',
  'Denied (scope)',
  'Denied (account)',
  'Rejected (subscription limit reached)',
];

export interface SubscribeAckRejection {
  readonly category: SubscribeRejectCategory;
  /**
   * How many topics fell in this category: the number the server gave for `Rejected`, or the
   * number of names it listed (counted, not kept) for the others. `null` when it could not be read.
   */
  readonly count: number | null;
}

/** The typed result of a subscribe that waited for its ack. */
export interface SubscribeAckResult {
  /** Echo of the method the client sent (`SUBSCRIBE`). */
  readonly method: string;
  /** Echo of the channel the client sent (`TRADING`). */
  readonly channel: string;
  /**
   * Allowlist: only `ok` or `error` (the server's two words, matched after trim and ignoring ASCII
   * case, and returned in lower case), else `unknown` (a fixed word, never the server text) with
   * `unparsed: true`. `error` and `unknown` are thrown by `subscribeWithAck`, so a result it
   * returns is `ok`.
   */
  readonly status: string;
  /**
   * A summary BUILT BY THE SDK from the parts of the server text it recognised, for example
   * `Subscribed to 2 topic(s). Denied (account): 1 topic(s)`; empty when nothing was recognised.
   * It is never the server text itself and holds no topic name. Do not branch on it: use
   * `subscribed`, `rejected`, `partial`.
   */
  readonly message: string;
  /** `N` of `Subscribed to N topic(s)` (it also counts duplicate topics); `null` when not found. */
  readonly subscribed: number | null;
  /** Refusal categories found in `message` (text based, see the module note); empty when none. */
  readonly rejected: readonly SubscribeAckRejection[];
  /** `status` is `ok` but at least one topic was refused: the subscribe only partly worked. */
  readonly partial: boolean;
  /**
   * Present (`true`) only when part of the server text was NOT recognised and was dropped (the
   * wording changed, the text is not a string, or `status` is not `ok`/`error`); absent otherwise.
   * The dropped text may have held topic names, so it is not exposed; treat the result as
   * incomplete and check the subscription by other means.
   */
  readonly unparsed?: boolean;
}

// Control (incl. \r \n), format (bidi overrides, zero-width), line/paragraph separators, lone surrogates.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** Remove control characters, trim, and cut to `max` UTF-16 units on a character edge. */
export function cleanAckText(text: unknown, max: number = MAX_ACK_MESSAGE_CHARS): string {
  if (typeof text !== 'string' || text === '') return '';
  let out = '';
  let units = 0;
  for (const char of text.replace(UNSAFE, '').trim()) {
    if (units + char.length > max) break;
    out += char;
    units += char.length;
  }
  return out.trimEnd();
}

// `. Category: ` markers the server inserts; the lookahead keeps the next marker for the split.
const MARKER = /\.\s*(Invalid|Denied \(scope\)|Denied \(account\)|Rejected \(subscription limit reached\)):\s*/g;

interface ParsedMessage {
  head: string;
  rejected: SubscribeAckRejection[];
  /** Text after `Rejected` that is not just `N topic(s)`: unknown text, dropped. */
  stray: boolean;
}

function parseMessage(text: string): ParsedMessage {
  const matches = [...text.matchAll(MARKER)];
  if (matches.length === 0) return { head: text, rejected: [], stray: false };
  const first = matches[0] as RegExpMatchArray;
  const head = text.slice(0, first.index);
  const rejected: SubscribeAckRejection[] = [];
  let stray = false;
  matches.forEach((match, i) => {
    const category = match[1] as SubscribeRejectCategory;
    const start = (match.index as number) + match[0].length;
    const next = matches[i + 1];
    const body = text.slice(start, next === undefined ? undefined : next.index).trim();
    let count: number | null = null;
    if (category === 'Rejected (subscription limit reached)') {
      const found = /^(\d{1,9})\s+topic\(s\)\.?/.exec(body);
      count = found === null ? null : Number.parseInt(found[1] as string, 10);
      // anything but "N topic(s)" is unknown text: dropped and flagged
      if (found === null || body.slice(found[0].length).trim() !== '') stray = true;
    } else if (body !== '') {
      count = body.split(',').filter((name) => name.trim() !== '').length;
    }
    rejected.push({ category, count });
  });
  return { head, rejected, stray };
}

// Heads the server writes before the categories (EventSubscriptionHandler / WsSessionHandler). Only
// these exact texts, or "Subscribed to N topic(s)", are rebuilt into the message; nothing else is.
const SUBSCRIBED_HEAD = /^Subscribed to (\d{1,9}) topic\(s\)\.?/;
const KNOWN_HEADS: readonly string[] = [
  'No valid topics to subscribe',
  'Only TRADING channel is supported',
  'Unknown method',
];

interface ReadHead {
  /** SDK-built text for the head (a fixed string, or built from a number); '' if unrecognised. */
  text: string;
  subscribed: number | null;
  /** Some of the head was not recognised and was dropped. */
  unparsed: boolean;
}

function readHead(head: string): ReadHead {
  const trimmed = head.trim();
  if (trimmed === '') return { text: '', subscribed: null, unparsed: false };
  const found = SUBSCRIBED_HEAD.exec(trimmed);
  if (found !== null) {
    const n = Number.parseInt(found[1] as string, 10);
    return {
      text: `Subscribed to ${n} topic(s)`,
      subscribed: n,
      unparsed: trimmed.slice(found[0].length).trim() !== '',
    };
  }
  const known = KNOWN_HEADS.find((item) => trimmed === item || trimmed === `${item}.`);
  if (known !== undefined) return { text: known, subscribed: null, unparsed: false };
  return { text: '', subscribed: null, unparsed: true };
}

/** The status of an ack whose `status` is not on the allowlist. A fixed word, never server text. */
export const UNKNOWN_ACK_STATUS = 'unknown';

/** Longest raw `status` looked at; anything longer is not `ok`/`error`. */
const MAX_STATUS_CHARS = 32;

// No `u` flag on purpose: without it `i` folds ASCII only (no Kelvin sign for `k` in `ok`).
const STATUS_ALLOWLIST = /^(ok|error)$/i;

/**
 * FAIL CLOSED allowlist for `status`: the server's two words `ok` / `error`, after trim and ignoring
 * ASCII case, are returned in lower case. Anything else (missing, not a string, empty, too long,
 * control character, an unknown word such as `denied`) is `unknown`, never echoed.
 */
function readStatus(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_STATUS_CHARS) return UNKNOWN_ACK_STATUS;
  const found = STATUS_ALLOWLIST.exec(value.trim());
  return found === null ? UNKNOWN_ACK_STATUS : (found[1] as string).toLowerCase();
}

function describeRejection(item: SubscribeAckRejection): string {
  return item.count === null ? item.category : `${item.category}: ${item.count} topic(s)`;
}

/**
 * Build the result from an ack frame. Never throws. FAIL CLOSED: the `message` of the result is
 * built here from recognised parts only (fixed wording and numbers); no server text and no topic
 * name is copied into it. The caller decides what `status === 'error'` means.
 */
export function subscribeAckFromFrame(frame: Record<string, unknown>): SubscribeAckResult {
  const rawMessage = frame.message;
  const isText = typeof rawMessage === 'string';
  // a message that is neither text nor empty cannot be read: dropped and flagged
  const odd = !isText && rawMessage !== undefined && rawMessage !== null;
  const { head, rejected, stray } = parseMessage(isText ? rawMessage.replace(UNSAFE, '') : '');
  const headPart = readHead(head);
  const message = cleanAckText(
    [headPart.text, ...rejected.map(describeRejection)].filter((part) => part !== '').join('. '),
  );
  const status = readStatus(frame.status);
  const result: SubscribeAckResult = {
    method: typeof frame.method === 'string' ? cleanAckText(frame.method, 64) : '',
    channel: typeof frame.channel === 'string' ? cleanAckText(frame.channel, 64) : '',
    status,
    message,
    subscribed: headPart.subscribed,
    rejected,
    partial: status === 'ok' && rejected.length > 0,
  };
  // a status off the allowlist is text that was dropped: flagged like any other unknown text
  return odd || stray || headPart.unparsed || status === UNKNOWN_ACK_STATUS
    ? { ...result, unparsed: true }
    : result;
}
