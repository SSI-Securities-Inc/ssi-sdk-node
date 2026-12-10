import { Timeframe } from '../enums/timeframe.js';
import { ValidationError } from '../exceptions.js';

/**
 * Topic types the server implements. `asset.*`/`margin.*` are not live yet, so they are
 * deliberately absent: subscribing to them would only ever be silently ignored.
 */
export const TOPIC_TYPES: ReadonlySet<string> = new Set([
  'trade',
  'quote',
  'room',
  'put',
  'oddlot',
  'market',
  'order',
  'portfolio',
  'trade.index',
  'indexsummary',
]);

/** Candle intervals the stream serves (and only on trade / trade.index). */
export const STREAM_INTERVALS: ReadonlySet<string> = new Set(['tick', '1m', '5m']);
export type StreamInterval = 'tick' | '1m' | '5m';

const INTERVAL_TOPIC_TYPES = new Set(['trade', 'trade.index']);
const ACCOUNT_TOPIC_TYPES = new Set(['order', 'portfolio']); // account numbers: sent as given

/**
 * `@*` is how the server fans a basket index (VN30) or an exchange (HOSE) out to its symbols:
 * without it `trade.VN30` is just an exact key that never matches a tick.
 */
export const STREAM_INTERVAL_ALL = '*';
const ALL_INTERVAL_TOPIC_TYPES = new Set(['trade', 'quote', 'room', 'put', 'oddlot']);

// The index of HNX+UPCOM is called HNXUPCOMINDEX on the server; UPCOMINDEX is the common alias.
const ALIASES: Record<string, string> = { UPCOMINDEX: 'HNXUPCOMINDEX' };

/**
 * Most distinct codes one `-`-separated topic may name, and the longest single code (the
 * server's `TopicPattern.MaxSymbolsPerTopic` / `MaxSymbolLength`). An `order` / `portfolio`
 * account key has no length cap.
 */
export const MAX_SYMBOLS_PER_TOPIC = 100;
export const MAX_SYMBOL_LENGTH = 64;

// One code / index / exchange code of a market-type topic: letters, digits and `_`, 1..64.
const SYMBOL_RE = new RegExp(`^[A-Za-z0-9_]{1,${MAX_SYMBOL_LENGTH}}$`);

// An `order` / `portfolio` account key is ONE token: it may contain `-` but is never split into a
// list. No length cap (the server has none, the SDK must not be stricter); only the character set
// is checked: no whitespace, control character, `@`, `,`, `.` or `*`.
const ACCOUNT_KEY_RE = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*$/;

/**
 * Check the filter the way the server's `TopicPattern.ParseList` would.
 *
 * Market-type filter: `*`, one code, or a LIST of codes joined with `-` (`ACB-SSI-HPG` is the
 * three symbols, not an alphabetical range): at most 100 distinct codes (case-insensitive, a
 * repeat is dropped by the server and does not count), each 1..64 letters, digits or `_`.
 * `order` / `portfolio` filter: `*` or one account key. The message never repeats the filter
 * (an account key must not reach logs).
 */
function validateFilter(topicType: string, filter: unknown): void {
  if (typeof filter !== 'string' || filter.length === 0) {
    throw new ValidationError('invalid topic filter: empty or not a string');
  }
  if (filter === '*') return;
  if (ACCOUNT_TOPIC_TYPES.has(topicType)) {
    if (!ACCOUNT_KEY_RE.test(filter)) {
      throw new ValidationError(
        `invalid ${topicType} topic filter: use '*' or one account key of letters, digits, '_' and '-'`,
      );
    }
    return;
  }
  const distinct = new Set<string>();
  for (const item of filter.split('-')) {
    if (!SYMBOL_RE.test(item)) {
      throw new ValidationError(
        `invalid topic filter: each symbol must be 1..${MAX_SYMBOL_LENGTH} letters, digits or '_' ` +
          "(a '-' separates symbols in a list)",
      );
    }
    distinct.add(item.toUpperCase());
  }
  if (distinct.size > MAX_SYMBOLS_PER_TOPIC) {
    throw new ValidationError(
      `a topic may name at most ${MAX_SYMBOLS_PER_TOPIC} distinct symbols, got ${distinct.size}`,
    );
  }
}

/** Interval as the text after `@` (`tick` is case-insensitive, `1M` is not). */
function intervalText(interval: Timeframe | string | null | undefined): string | undefined {
  if (interval === null || interval === undefined) return undefined;
  const text = String(interval);
  return text.toLowerCase() === 'tick' ? 'tick' : text;
}

/**
 * Build one topic string, e.g. `trade.VNM@1m` or `trade.index.VN30`.
 *
 * @param topicType - One of TOPIC_TYPES.
 * @param filter - `*`, a code (`VNM`, `HOSE`) or a LIST of codes joined with `-`
 *   (`trade.ACB-SSI-HPG@tick` = ACB, SSI and HPG; it is not an alphabetical range). A list holds
 *   up to 100 distinct codes, each 1..64 letters, digits or `_`, and every code counts once
 *   toward the server's 100-subscription cap per connection. A comma list is rejected (pass the
 *   codes to buildTopics for one topic per code). Codes are upper-cased (`vn30` -> `VN30`)
 *   except for `order` / `portfolio`, whose filter is `*` or ONE account key (letters, digits,
 *   `_` and `-`, no length cap) and is never split. `UPCOMINDEX` is rewritten to `HNXUPCOMINDEX`.
 * @param interval - `tick`, `1m` or `5m`; only valid for `trade` and `trade.index`;
 *   `trade.index` candles take concrete indices (one or a list), not `*`. `*`
 *   (STREAM_INTERVAL_ALL) is the basket/exchange fan-out (`trade.VN30@*`, `quote.HOSE@*`): valid
 *   for `trade`, `quote`, `room`, `put` and `oddlot` with ONE concrete index or exchange code,
 *   never with a list. Bare `trade.VN30` is only an exact key: use `@tick` for a symbol and `@*`
 *   for a basket or exchange.
 * @throws ValidationError if the type, filter or interval is not accepted.
 */
export function buildTopic(
  topicType: string,
  filter: string = '*',
  interval?: Timeframe | string | null,
): string {
  if (!TOPIC_TYPES.has(topicType)) {
    throw new ValidationError(`unknown topic type '${topicType}'`);
  }
  validateFilter(topicType, filter);
  if (!ACCOUNT_TOPIC_TYPES.has(topicType)) filter = filter.toUpperCase();
  filter = ALIASES[filter] ?? filter;

  const topic = `${topicType}.${filter}`;
  const text = intervalText(interval);
  if (text === undefined) return topic;
  if (text === STREAM_INTERVAL_ALL) {
    if (!ALL_INTERVAL_TOPIC_TYPES.has(topicType)) {
      throw new ValidationError(`interval '*' is not valid for ${topicType}`);
    }
    if (filter.includes('-')) {
      throw new ValidationError(
        "interval '*' cannot be used with a symbol list; give one index or exchange code",
      );
    }
    if (!SYMBOL_RE.test(filter)) {
      throw new ValidationError("interval '*' needs one concrete index or exchange code");
    }
    return `${topic}@${text}`;
  }
  if (!INTERVAL_TOPIC_TYPES.has(topicType)) {
    throw new ValidationError(`interval is only valid for trade and trade.index, not ${topicType}`);
  }
  if (!STREAM_INTERVALS.has(text)) {
    throw new ValidationError(
      `interval must be one of ${[...STREAM_INTERVALS].sort().join(', ')}, got '${text}'`,
    );
  }
  // A list of concrete indices is fine (each code is one index's own candle); only `*` is refused.
  if (topicType === 'trade.index' && filter === '*') {
    throw new ValidationError('trade.index intervals need one concrete index, not a wildcard');
  }
  return `${topic}@${text}`;
}

/** Build one topic per filter (see buildTopic); an empty list is an error. */
export function buildTopics(
  topicType: string,
  filters: string[],
  interval?: Timeframe | string | null,
): string[] {
  if (!filters || filters.length === 0) {
    throw new ValidationError('at least one symbol is required');
  }
  return filters.map((item) => buildTopic(topicType, item, interval));
}
