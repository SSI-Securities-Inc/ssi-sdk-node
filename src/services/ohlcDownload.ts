/**
 * OHLC file download (Node only: uses `node:fs` and `node:path`).
 *
 * Two server steps hidden from the caller: `GET data/file` lists files and their one-time download
 * links, then `GET <dataLink>` streams each Parquet file. The SDK does not read Parquet.
 *
 * Security notes:
 * - the file name is built here from validated parts, never taken from `Content-Disposition`;
 * - a link is used only if it is https, on the `apiUrl` host (or a `Config.downloadHosts` entry),
 *   with the exact download path and a single `token` query; the access token goes nowhere else;
 * - redirects are never followed; the link and its token never reach a log, an error, its cause or
 *   a result;
 * - files are written to a random `.part` file inside the destination, then moved into place.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { isIP } from 'node:net';
import * as path from 'node:path';
import { constants as fsConstants, type Stats } from 'node:fs';
import type { Readable } from 'node:stream';
import { RestClient } from '../transport/restClient.js';
import { OhlcDownloadOptions, OhlcFile } from '../models/marketData.js';
import { Timeframe } from '../enums/timeframe.js';
import {
  APIError,
  AuthenticationError,
  ForbiddenError,
  RateLimitError,
  SSIError,
  ValidationError,
} from '../exceptions.js';
import { createLogger, Logger } from '../utils/logger.js';
import { isDebugLevel, type HttpLogContext } from '../utils/httpLog.js';
import { SENSITIVE_KEYS } from '../utils/redact.js';

const FILE_ENDPOINT = '/api/v3/data/file';
const DOWNLOAD_PATH = '/api/v3/data/download';
const NO_DATA_MSG = 'No data in requested range';

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 ** 3;
const DEFAULT_MAX_REQUESTS = 60;
const DEFAULT_FILE_TIMEOUT_MS = 30 * 60 * 1000;
/** One try plus two retries per file, all failure kinds together. */
const MAX_ATTEMPTS = 3;
const MAX_RATE_WAIT_MS = 30_000;
const MAX_LINK_LENGTH = 4096;
const MAX_FILES_PER_RESPONSE = 1000;
const ERROR_BODY_LIMIT = 4096;

const CODE_TOKEN_DENIED = '403214';
const CODE_TOO_MANY_DOWNLOADS = '429212';
const CODE_TOKEN_UNAVAILABLE = '503207';
const CODE_INTERRUPTED = 'DOWNLOAD_INTERRUPTED';

// ---------------------------------------------------------------------------
// Calendar days (counted by hand: `Date` bends years 0-99 and depends on the machine time zone)
// ---------------------------------------------------------------------------

interface Civil {
  y: number;
  m: number;
  d: number;
}

const SLASH_DATE_RE = /^([0-9]{4})\/([0-9]{2})\/([0-9]{2})$/;
const ISO_DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const VN_OFFSET_MS = 7 * 3600 * 1000;

function isLeap(y: number): boolean {
  return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

function daysInMonth(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

/** Days since 1970-01-01 (proleptic Gregorian). */
function daysFromCivil(c: Civil): number {
  const y = c.m <= 2 ? c.y - 1 : c.y;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (c.m + (c.m > 2 ? -3 : 9)) + 2) / 5) + c.d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): Civil {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

function pad(n: number, len: number): string {
  return String(n).padStart(len, '0');
}

const fmtSlash = (c: Civil): string => `${pad(c.y, 4)}/${pad(c.m, 2)}/${pad(c.d, 2)}`;
const fmtIso = (c: Civil): string => `${pad(c.y, 4)}-${pad(c.m, 2)}-${pad(c.d, 2)}`;

function matchCivil(match: RegExpExecArray | null): Civil | undefined {
  if (match === null) return undefined;
  const c = { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
  return c.y >= 1 && c.m >= 1 && c.m <= 12 && c.d >= 1 && c.d <= daysInMonth(c.y, c.m) ? c : undefined;
}

/** Today in Vietnam (UTC+7, fixed offset), as the server counts it; never the machine time zone. */
function todayVn(): Civil {
  const t = new Date(Date.now() + VN_OFFSET_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** `c` plus `n` calendar months; a day the target month lacks becomes that month's last day. */
function addMonthsClamped(c: Civil, n: number): Civil {
  const index = c.y * 12 + (c.m - 1) + n;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return { y, m, d: Math.min(c.d, daysInMonth(y, m)) };
}

/** What a file covers, from the `date` the server gave it (null for the 1d history). */
function periodOf(timeframe: Timeframe, date: Civil | null): { start: Civil; end: Civil } | null {
  if (date === null) return null;
  if (timeframe === Timeframe.MINUTE_15) {
    return { start: { y: date.y, m: date.m, d: 1 }, end: { y: date.y, m: date.m, d: daysInMonth(date.y, date.m) } };
  }
  // 1m: Monday to Sunday of the week holding `date` (it may be a Tuesday after a Monday holiday).
  const days = daysFromCivil(date);
  const sinceMonday = (((days + 4) % 7) + 6) % 7; // 1970-01-01 was a Thursday
  return { start: civilFromDays(days - sinceMonday), end: civilFromDays(days - sinceMonday + 6) };
}

// ---------------------------------------------------------------------------
// Input checks (all before the first request or the first byte written)
// ---------------------------------------------------------------------------

/** Short printable echo of a bad value for an error message. */
function shown(value: unknown): string {
  if (typeof value === 'string') {
    return `'${value.slice(0, 32).replace(/[^\x20-\x7e]/g, '?')}${value.length > 32 ? '...' : ''}'`;
  }
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  return `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`;
}

const SYMBOL_RE = /^[A-Za-z0-9]{1,12}$/;

function checkSymbol(symbol: unknown): string {
  if (typeof symbol !== 'string' || !SYMBOL_RE.test(symbol)) {
    throw new ValidationError(`symbol must be 1-12 ASCII letters or digits, got ${shown(symbol)}`);
  }
  return symbol.toUpperCase();
}

function checkTimeframe(timeframe: unknown): Timeframe {
  if (timeframe === Timeframe.MINUTE_1 || timeframe === Timeframe.MINUTE_15) return timeframe;
  if (timeframe === Timeframe.DAY_1) {
    throw new ValidationError("timeframe 1d is not accepted here; use downloadOhlcDailyHistory for 1d files");
  }
  throw new ValidationError(`timeframe must be 1m or 15m, got ${shown(timeframe)}`);
}

function checkDate(value: unknown, field: string): Civil {
  const c = typeof value === 'string' ? matchCivil(SLASH_DATE_RE.exec(value)) : undefined;
  if (c === undefined) throw new ValidationError(`${field} must be a real date formatted YYYY/MM/DD, got ${shown(value)}`);
  return c;
}

function checkRange(fromDate: unknown, toDate: unknown, fromField: string, toField: string): [Civil, Civil] {
  const from = checkDate(fromDate, fromField);
  const to = checkDate(toDate, toField);
  if (daysFromCivil(from) > daysFromCivil(to)) {
    throw new ValidationError(`${fromField} must not be after ${toField}`);
  }
  if (daysFromCivil(to) > daysFromCivil(todayVn())) {
    throw new ValidationError(`${toField} must not be after today (Vietnam time)`);
  }
  return [from, to];
}

function checkDestDir(destDir: unknown): string {
  if (typeof destDir !== 'string' || destDir.trim() === '' || destDir.includes('\0')) {
    throw new ValidationError('destDir must be a non-empty string without NUL characters');
  }
  return destDir;
}

function positiveInt(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(`${field} must be an integer >= 1`);
  }
  return value;
}

interface HostRule {
  hostname: string;
  /** '' = the default port of the link's scheme. */
  port: string;
}

interface Options {
  overwrite: boolean;
  signal?: AbortSignal;
  maxFileBytes: number;
  maxRequests: number;
  fileTimeoutMs: number;
}

const OPTION_NAMES: ReadonlySet<string> = new Set([
  'overwrite',
  'signal',
  'maxFileBytes',
  'maxRequests',
  'fileTimeoutMs',
]);

/** One `Config.downloadHosts` entry (already validated by Config). Fails closed; never echoes it. */
function parseHostRule(entry: unknown): HostRule {
  try {
    if (typeof entry !== 'string') throw new Error('not a string');
    const url = new URL(`https://${entry}`);
    if (url.hostname === '') throw new Error('empty host');
    return { hostname: url.hostname, port: url.port };
  } catch {
    throw new ValidationError('Config.downloadHosts has an invalid entry');
  }
}

function checkOptions(options: unknown): Options {
  if (options === undefined || options === null) options = {};
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new ValidationError('options must be an object');
  }
  const o = options as Record<string, unknown>;
  const unknownKeys = Object.keys(o).filter((key) => !OPTION_NAMES.has(key));
  if (unknownKeys.length > 0) {
    throw new ValidationError(`Unknown download option(s): ${unknownKeys.map((k) => shown(k)).join(', ')}`);
  }
  if (o.overwrite !== undefined && typeof o.overwrite !== 'boolean') {
    throw new ValidationError('overwrite must be a boolean');
  }
  const signal = o.signal;
  if (
    signal !== undefined &&
    (typeof signal !== 'object' ||
      signal === null ||
      typeof (signal as AbortSignal).aborted !== 'boolean' ||
      typeof (signal as AbortSignal).addEventListener !== 'function')
  ) {
    throw new ValidationError('signal must be an AbortSignal');
  }
  return {
    overwrite: o.overwrite === true,
    signal: signal as AbortSignal | undefined,
    maxFileBytes: positiveInt(o.maxFileBytes, 'maxFileBytes', DEFAULT_MAX_FILE_BYTES),
    maxRequests: positiveInt(o.maxRequests, 'maxRequests', DEFAULT_MAX_REQUESTS),
    fileTimeoutMs: positiveInt(o.fileTimeoutMs, 'fileTimeoutMs', DEFAULT_FILE_TIMEOUT_MS),
  };
}

// ---------------------------------------------------------------------------
// Plan: which requests to make
// ---------------------------------------------------------------------------

interface Chunk {
  from: Civil;
  to: Civil;
}

interface Plan {
  symbol: string;
  timeframe: Timeframe;
  /** The 1d history: one request without dates. */
  daily: boolean;
  chunks: Chunk[];
}

/** 1m: back-to-back pieces that each end by `from + 2 calendar months` (the server's limit). */
function splitChunks(timeframe: Timeframe, from: Civil, to: Civil, limit: number): Chunk[] {
  if (timeframe !== Timeframe.MINUTE_1) return [{ from, to }];
  const last = daysFromCivil(to);
  const chunks: Chunk[] = [];
  let cursor = daysFromCivil(from);
  while (cursor <= last) {
    const start = civilFromDays(cursor);
    const end = Math.min(last, daysFromCivil(addMonthsClamped(start, 2)));
    chunks.push({ from: start, to: civilFromDays(end) });
    if (chunks.length > limit) break; // far past the cap: stop counting
    cursor = end + 1;
  }
  return chunks;
}

function buildRangePlan(
  symbolArg: unknown,
  timeframeArg: unknown,
  from: Civil,
  to: Civil,
  options: Options,
): Plan {
  const symbol = checkSymbol(symbolArg);
  const timeframe = checkTimeframe(timeframeArg);
  const chunks = splitChunks(timeframe, from, to, options.maxRequests);
  if (chunks.length > options.maxRequests) {
    throw new ValidationError(
      `The range needs more than maxRequests (${options.maxRequests}) requests; narrow it or raise maxRequests`,
    );
  }
  return { symbol, timeframe, daily: false, chunks };
}

// ---------------------------------------------------------------------------
// Download link check (the access token is sent to no other place)
// ---------------------------------------------------------------------------

interface LinkRules {
  api?: { protocol: string; hostname: string; port: string };
  hosts: HostRule[];
}

function defaultPort(protocol: string): string {
  return protocol === 'https:' ? '443' : '80';
}

function isIpLiteral(hostname: string): boolean {
  return isIP(hostname.replace(/^\[|\]$/g, '')) !== 0;
}

function linkRulesFor(rc: RestClient): LinkRules {
  let api: LinkRules['api'];
  try {
    const u = new URL(rc.getConfig().apiUrl);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      api = { protocol: u.protocol, hostname: u.hostname, port: u.port || defaultPort(u.protocol) };
    }
  } catch {
    api = undefined;
  }
  return { api, hosts: (rc.getConfig().downloadHosts ?? []).map(parseHostRule) };
}

function rejectedLink(): APIError {
  return new APIError('Download link rejected: unexpected format or host', 'DOWNLOAD_LINK_REJECTED');
}

/** The parsed link when it is allowed, else an `APIError` that never repeats the link. */
function validateLink(raw: unknown, rules: LinkRules): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LINK_LENGTH || raw.includes('#')) {
    throw rejectedLink();
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw rejectedLink();
  }
  const httpAllowed = rules.api?.protocol === 'http:';
  if (url.protocol !== 'https:' && !(httpAllowed && url.protocol === 'http:')) throw rejectedLink();
  if (url.username !== '' || url.password !== '' || url.hash !== '') throw rejectedLink();
  if (url.pathname !== DOWNLOAD_PATH) throw rejectedLink();
  const query = [...url.searchParams];
  if (query.length !== 1 || query[0]![0] !== 'token' || query[0]![1] === '') throw rejectedLink();

  const port = url.port || defaultPort(url.protocol);
  const listed = rules.hosts.some((h) => h.hostname === url.hostname && (h.port || defaultPort(url.protocol)) === port);
  const sameAsApi =
    rules.api !== undefined &&
    !isIpLiteral(url.hostname) && // an IP literal must be listed explicitly
    rules.api.hostname === url.hostname &&
    rules.api.port === port;
  if (!listed && !sameAsApi) throw rejectedLink();
  return url;
}

// ---------------------------------------------------------------------------
// Step 1: GET data/file
// ---------------------------------------------------------------------------

interface Listing {
  /** The server's `date` (YYYY-MM-DD), or null for the 1d history. */
  date: Civil | null;
  url: URL;
}

function unexpectedListing(): APIError {
  return new APIError('Unexpected response while listing OHLC files', 'UNEXPECTED_RESPONSE');
}

function isNoData(err: unknown): boolean {
  if (!(err instanceof APIError) || err.statusCode !== 400 || String(err.code) !== '400') return false;
  const body = err.responseBody;
  const msg = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).msg : undefined;
  return typeof msg === 'string' && msg.trim() === NO_DATA_MSG;
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SSIError('Download cancelled', { code: 'ERR_CANCELED' });
}

/** Files of one request, links checked, oldest first. The response body is never kept or echoed. */
async function listFiles(
  rc: RestClient,
  plan: Plan,
  chunk: Chunk | undefined,
  rules: LinkRules,
  signal?: AbortSignal,
  log?: HttpLogContext,
): Promise<Listing[]> {
  checkCancelled(signal);
  const params: Record<string, unknown> = { symbol: plan.symbol, timeFrame: plan.timeframe };
  if (chunk !== undefined) {
    params.fromDate = fmtSlash(chunk.from);
    params.toDate = fmtSlash(chunk.to);
  }
  let body: unknown;
  try {
    body = await rc.request('GET', FILE_ENDPOINT, {
      params,
      signal,
      sanitizeError: cleanErrorValue(rc),
      ...(log ? { log } : {}),
    });
  } catch (err) {
    if (isNoData(err)) return [];
    throw cleanListError(rc, err);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw unexpectedListing();
  const files = (body as Record<string, unknown>).files;
  if (!Array.isArray(files) || files.length > MAX_FILES_PER_RESPONSE || (plan.daily && files.length > 1)) {
    throw unexpectedListing();
  }
  const out: Listing[] = [];
  for (const item of files) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw unexpectedListing();
    const { date, dataLink } = item as Record<string, unknown>;
    out.push({ date: checkResponseDate(date, plan, chunk), url: validateLink(dataLink, rules) });
  }
  return out.sort((a, b) => (a.date === null || b.date === null ? 0 : daysFromCivil(a.date) - daysFromCivil(b.date)));
}

/** The `date` of a listed file must look right for the timeframe and touch the range asked for. */
function checkResponseDate(date: unknown, plan: Plan, chunk: Chunk | undefined): Civil | null {
  if (plan.daily) {
    if (date === null || date === undefined) return null;
    throw unexpectedListing();
  }
  const c = typeof date === 'string' ? matchCivil(ISO_DATE_RE.exec(date)) : undefined;
  if (c === undefined || chunk === undefined) throw unexpectedListing();
  if (plan.timeframe === Timeframe.MINUTE_15 && c.d !== 1) throw unexpectedListing();
  const period = periodOf(plan.timeframe, c)!;
  if (daysFromCivil(period.end) < daysFromCivil(chunk.from) || daysFromCivil(period.start) > daysFromCivil(chunk.to)) {
    throw unexpectedListing();
  }
  return c;
}

// ---------------------------------------------------------------------------
// Step 2: GET <dataLink> (one file)
// ---------------------------------------------------------------------------

interface Run {
  rc: RestClient;
  plan: Plan;
  options: Options;
  rules: LinkRules;
  /** Canonical destination directory. */
  base: string;
  logger: Logger;
  /** True at DEBUG level: only then are the tags for the request lines built. */
  debug: boolean;
  /** The listing request being worked on (`i` of `n`), for the DEBUG tags. */
  seg?: { i: number; n: number };
}

function cancelledError(): SSIError {
  return new SSIError('Download cancelled', { code: 'ERR_CANCELED' });
}

function retryAfterMs(headers: Record<string, string>): number | undefined {
  const text = headers['retry-after']?.trim();
  return text !== undefined && /^\d+(\.\d+)?$/.test(text) ? Math.round(parseFloat(text) * 1000) : undefined;
}

const REDACTED = '[redacted]';
const MAX_CLEAN_DEPTH = 8;
const WHITESPACE = /\s/;
const LINK_RE = /https?:\/\/\S+/gi;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

const isBearerSeparator = (ch: string): boolean => WHITESPACE.test(ch) || ch === ':' || ch === '=';

/** True when the word `Bearer` (any letter case) starts at `at` and is followed by a separator or the end. */
function bearerWordAt(text: string, at: number): boolean {
  const first = text[at];
  if (first !== 'b' && first !== 'B') return false;
  return text.slice(at, at + 6).toLowerCase() === 'bearer' && (at + 6 >= text.length || isBearerSeparator(text[at + 6]!));
}

/**
 * Mask the value after every `Bearer` (any letter case). One pass over the text, no backtracking: the
 * cost is linear in the length even for hostile input. The value runs up to the next white space. A run
 * of `Bearer` words ("Bearer  Bearer  value") becomes one `Bearer [redacted]`: the exception constructor
 * masks a second `Bearer` as if it were a value, which would leave the real value behind it in the clear.
 */
function maskBearerValues(text: string): string {
  const n = text.length;
  let out = '';
  let copied = 0;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if ((ch !== 'b' && ch !== 'B') || (next !== 'e' && next !== 'E') || text.slice(i, i + 6).toLowerCase() !== 'bearer') {
      i++;
      continue;
    }
    let at = i; // the last `Bearer` word of the run
    let j: number;
    for (;;) {
      j = at + 6;
      while (j < n && isBearerSeparator(text[j]!)) j++;
      if (j === at + 6 || j >= n || !bearerWordAt(text, j)) break;
      at = j;
    }
    if (j === at + 6 || j >= n) {
      i = at + 6; // no separator or no value: nothing to mask, and nothing was scanned twice
      continue;
    }
    let k = j;
    while (k < n && !WHITESPACE.test(text[k]!)) k++;
    out += `${text.slice(copied, i + 6)} ${REDACTED}`;
    copied = k;
    i = k;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * Mask every `token=<value>` pair, also `token: <value>`, `token = <value>` and a JSON `"token":"<value>"`
 * (any letter case, so `access_token=` goes too). A value in double or single quotes runs to the closing
 * quote (a backslash escapes the next character, an open quote runs to the end); any other value runs to
 * the next white space or `&`. The whole pair is replaced. One pass, the scan only moves forward.
 */
function maskTokenParams(text: string): string {
  const n = text.length;
  let out = '';
  let copied = 0;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    const next = text[i + 1];
    if ((ch !== 't' && ch !== 'T') || (next !== 'o' && next !== 'O') || text.slice(i, i + 5).toLowerCase() !== 'token') {
      i++;
      continue;
    }
    let j = i + 5;
    if (text[j] === '"' || text[j] === "'") j++; // the closing quote of a JSON key
    while (j < n && WHITESPACE.test(text[j]!)) j++;
    if (j >= n || (text[j] !== '=' && text[j] !== ':')) {
      i += 5;
      continue;
    }
    j++;
    while (j < n && WHITESPACE.test(text[j]!)) j++;
    let k = j;
    const quote = text[j];
    if (quote === '"' || quote === "'") {
      k = j + 1;
      while (k < n && text[k] !== quote) k += text[k] === '\\' ? 2 : 1;
      k = Math.min(k + 1, n);
    } else {
      while (k < n && !WHITESPACE.test(text[k]!) && text[k] !== '&') k++;
    }
    out += text.slice(copied, i) + REDACTED;
    copied = k;
    i = k;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * Text that came from the server, made safe to show: no access token (as is, URL-encoded or after
 * `Bearer`), no download token (as is, URL-encoded or as `token=...`) and no link. Control characters
 * go first so that none can split a pattern.
 */
function cleanText(rc: RestClient, text: string, linkToken = ''): string {
  let out = rc.maskAccessToken(text.replace(CONTROL_RE, ' '));
  if (linkToken !== '') {
    out = out.split(linkToken).join(REDACTED).split(encodeURIComponent(linkToken)).join(REDACTED);
  }
  return maskTokenParams(maskBearerValues(out)).replace(LINK_RE, '[url]');
}

/**
 * Copy of `value` with every string (and object key) cleaned; anything too deep is dropped. The value of a
 * key that names a secret (`token`, `password`...) is replaced whole, so no tail of it is left either.
 */
function cleanValue(value: unknown, clean: (s: string) => string, depth = 0): unknown {
  if (typeof value === 'string') return clean(value);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_CLEAN_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => cleanValue(item, clean, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      clean(k),
      v !== null && v !== undefined && SENSITIVE_KEYS.has(k.toLowerCase()) ? REDACTED : cleanValue(v, clean, depth + 1),
    ]),
  );
}

/**
 * Cleaner handed to the REST client for the listing call, so that the error is built from clean text and
 * the exception constructor has nothing left to mask. Fail closed: if cleaning breaks, the text is dropped.
 */
function cleanErrorValue(rc: RestClient): (value: unknown) => unknown {
  return (value) => {
    try {
      return cleanValue(value, (s) => cleanText(rc, s));
    } catch {
      return REDACTED;
    }
  };
}

/**
 * An error from the listing step, cleaned in place: message, stack, every own property (code, body,
 * headers...) and no `cause`. The class, the code and the status stay as they were. If cleaning fails,
 * a fixed error is returned instead (fail closed). Errors that are not an `SSIError` pass through.
 */
function cleanListError(rc: RestClient, err: unknown): unknown {
  if (!(err instanceof SSIError)) return err;
  try {
    const clean = (s: string): string => cleanText(rc, s);
    const target = err as unknown as Record<string, unknown>;
    const oldMessage = err.message;
    const oldStack = typeof err.stack === 'string' ? err.stack : '';
    for (const key of Object.getOwnPropertyNames(err)) {
      if (key === 'stack') continue;
      if (key === 'cause') delete target.cause;
      else target[key] = cleanValue(target[key], clean);
    }
    const prefix = [`${err.name}: `, 'Error: '].find((p) => oldStack.startsWith(p + oldMessage));
    err.stack = prefix === undefined ? `${err.name}: ${err.message}` : prefix + err.message + oldStack.slice(prefix.length + oldMessage.length);
    return err;
  } catch {
    return new APIError(
      'Unexpected response while listing OHLC files',
      'UNEXPECTED_RESPONSE',
      typeof err.statusCode === 'number' ? err.statusCode : undefined,
    );
  }
}

/** Error for a non-200 download answer: only status, code and a cleaned msg; never the raw body or URL. */
function downloadError(status: number, text: string, headers: Record<string, string>, clean: (s: string) => string): SSIError {
  let code: string | undefined;
  let msg = '';
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      const rec = body as Record<string, unknown>;
      if ((typeof rec.code === 'number' || typeof rec.code === 'string') && /^[A-Za-z0-9_-]{1,20}$/.test(String(rec.code))) {
        code = String(rec.code);
      }
      const raw = rec.msg ?? rec.message;
      if (typeof raw === 'string') {
        msg = clean(raw).slice(0, 200).trim();
      }
    }
  } catch {
    // not JSON: keep the generic message
  }
  const message = `API error ${status}${code !== undefined ? ` [${code}]` : ''}${msg ? `: ${msg}` : ''}`;
  const shownCode = code ?? String(status);
  const safeHeaders: Record<string, string> = {};
  // Allowlist + value check: a server may echo a token or link into any header, so `retry-after` is copied
  // only when it is plain ASCII digits (whole seconds, at most the wait cap); anything else is dropped.
  const retryAfter = headers['retry-after']?.trim();
  if (retryAfter !== undefined && /^[0-9]{1,10}$/.test(retryAfter) && Number(retryAfter) * 1000 <= MAX_RATE_WAIT_MS) {
    safeHeaders['retry-after'] = retryAfter;
  }
  if (status === 429) return new RateLimitError(message, retryAfterMs(headers), { code: shownCode, statusCode: status, headers: safeHeaders });
  if (status === 403) return new ForbiddenError(message, shownCode, status, undefined, safeHeaders);
  if (status === 401) return new AuthenticationError(message, shownCode, status, undefined, safeHeaders);
  return new APIError(message, shownCode, status, undefined, safeHeaders);
}

async function readSmall(stream: Readable, limit: number): Promise<string> {
  const parts: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      parts.push(buf);
      total += buf.length;
      if (total >= limit) break;
    }
  } catch {
    // an unreadable error body just gives a message without detail
  } finally {
    stream.destroy();
  }
  return Buffer.concat(parts).subarray(0, limit).toString('utf8');
}

interface AttemptResult {
  size: number;
  /** The destination appeared while downloading (another process) and `overwrite` is false. */
  existed: boolean;
}

function fsFailure(err: unknown): SSIError {
  if (err instanceof SSIError) return err;
  const raw = (err as NodeJS.ErrnoException | undefined)?.code;
  const code = typeof raw === 'string' && /^[A-Z0-9_]{1,20}$/.test(raw) ? raw : 'FS_ERROR';
  return new SSIError(`Cannot write the downloaded file: ${code}`, { code: 'FILE_WRITE_FAILED' });
}

async function lstatOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.lstat(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Temporary and final files are owner-only (no effect on Windows). */
const FILE_MODE = 0o600;

/** Node/OpenSSL error codes of a TLS (certificate or handshake) failure: never retried. */
const TLS_CODE_RE = /^(ERR_TLS_|ERR_SSL_|ERR_OSSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|EPROTO$)/;

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EINVAL', 'EACCES']);

/** Move `tmp` to `target`. With `overwrite` false it must never replace a file that is already there. */
async function finalize(tmp: string, target: string, overwrite: boolean): Promise<boolean> {
  if (overwrite) {
    await fs.rename(tmp, target); // replaces a symlink itself, never writes through it
    return false;
  }
  try {
    await fs.link(tmp, target); // atomic and fails if the target exists
    await fs.unlink(tmp);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return true;
    if (code === undefined || !LINK_UNSUPPORTED.has(code)) throw err;
  }
  // No hard links on this file system: check, then rename (not atomic against another process).
  if ((await lstatOrNull(target)) !== null) return true;
  await fs.rename(tmp, target);
  return false;
}

/** One try at one file: request, stream to a `.part` file, move into place. */
async function attemptDownload(
  run: Run,
  url: URL,
  target: string,
  name: string,
  deadlineAt: number,
  log?: HttpLogContext,
): Promise<AttemptResult> {
  const { rc, options } = run;
  const remaining = deadlineAt - Date.now();
  if (options.signal?.aborted) throw cancelledError();
  if (remaining <= 0) throw new APIError('Download took too long', 'DOWNLOAD_DEADLINE');

  const ac = new AbortController();
  let reason: 'user' | 'deadline' | 'idle' | undefined;
  let tooLarge = false;
  const onUserAbort = (): void => {
    reason ??= 'user';
    ac.abort();
  };
  options.signal?.addEventListener('abort', onUserAbort, { once: true });
  const deadlineTimer = setTimeout(() => {
    reason ??= 'deadline';
    ac.abort();
  }, remaining);
  let idleTimer: NodeJS.Timeout | undefined;
  let stream: Readable | undefined;
  let handle: fs.FileHandle | undefined;
  let tmp: string | undefined;
  let res: Awaited<ReturnType<RestClient['openDownload']>> | undefined;
  let received = 0; // bytes seen, for the DEBUG response line
  const idleMs = rc.getConfig().timeoutMs;

  const interrupted = (what: string): APIError => new APIError(`Download interrupted: ${what}`, CODE_INTERRUPTED);
  const failure = (): SSIError => {
    if (reason === 'user') return cancelledError();
    if (reason === 'deadline') return new APIError('Download took too long', 'DOWNLOAD_DEADLINE');
    return interrupted(reason === 'idle' ? 'no data received in time' : 'connection error');
  };

  try {
    try {
      res = await rc.openDownload(url, { signal: ac.signal, ...(log ? { log } : {}) });
    } catch (err) {
      if (reason !== undefined || (err instanceof SSIError && err.code === 'ERR_CANCELED')) throw failure();
      if (err instanceof SSIError && typeof err.code === 'string' && TLS_CODE_RE.test(err.code)) {
        throw new APIError('Download failed: TLS error, not retried', 'DOWNLOAD_TLS_ERROR');
      }
      if (err instanceof SSIError && !(err instanceof AuthenticationError) && err.code !== 'DOWNLOAD_LINK_REJECTED') {
        throw interrupted(String(err.code ?? 'network error'));
      }
      throw err;
    }
    stream = res.stream;
    const body = stream;
    ac.signal.addEventListener('abort', () => body.destroy(), { once: true });

    if (res.status >= 300 && res.status < 400) {
      stream.destroy();
      throw new APIError('Download refused: the server answered with a redirect, which is not followed', 'DOWNLOAD_REDIRECT', res.status);
    }
    if (res.status !== 200) {
      const text = await readSmall(stream, ERROR_BODY_LIMIT);
      received = Buffer.byteLength(text);
      const linkToken = url.searchParams.get('token') ?? '';
      throw downloadError(res.status, text, res.headers, (s) => cleanText(rc, s, linkToken));
    }

    tmp = path.join(run.base, `.${name}.${randomBytes(8).toString('hex')}.part`);
    handle = await fs.open(tmp, 'wx', FILE_MODE); // never reuses or follows an existing name
    let size = 0;
    const arm = (): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      if (idleMs > 0) {
        idleTimer = setTimeout(() => {
          reason ??= 'idle';
          body.destroy();
        }, idleMs);
      }
    };
    arm();
    try {
      for await (const chunk of stream) {
        const buf = chunk as Buffer;
        size += buf.length;
        received = size;
        if (size > options.maxFileBytes) {
          tooLarge = true;
          body.destroy();
          break;
        }
        try {
          await handle.write(buf);
        } catch (writeErr) {
          throw fsFailure(writeErr);
        }
        arm();
      }
    } catch (err) {
      if (err instanceof SSIError) throw err;
      throw failure();
    }
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (tooLarge) throw new APIError('Download refused: the file is larger than maxFileBytes', 'DOWNLOAD_TOO_LARGE');
    if (reason !== undefined) throw failure(); // the loop ended because we destroyed the stream
    if (size === 0) throw new APIError('Download returned an empty file', 'DOWNLOAD_EMPTY');

    try {
      await handle.sync();
    } catch {
      // not every platform supports fsync on this handle; the rename below is the commit point
    }
    await handle.close();
    handle = undefined;
    const existed = await finalize(tmp, target, options.overwrite);
    if (existed) {
      const st = await lstatOrNull(target);
      if (st === null || !st.isFile()) throw new ValidationError('Destination is not a regular file');
      return { size: st.size, existed: true };
    }
    tmp = undefined;
    return { size, existed: false };
  } catch (err) {
    throw err instanceof SSIError ? err : fsFailure(err);
  } finally {
    res?.logResponse?.(received);
    clearTimeout(deadlineTimer);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    options.signal?.removeEventListener('abort', onUserAbort);
    stream?.destroy();
    if (handle !== undefined) await handle.close().catch(() => undefined);
    if (tmp !== undefined) {
      await fs.unlink(tmp).catch(() => {
        run.logger.debug('Could not remove a temporary download file');
      });
    }
  }
}

/** Ask for a fresh link for ONE file (from = to = its first day; the 1d history has no dates). */
async function freshLink(run: Run, listing: Listing, log?: HttpLogContext): Promise<URL> {
  const period = periodOf(run.plan.timeframe, listing.date);
  const chunk = period === null ? undefined : { from: period.start, to: period.start };
  const files = await listFiles(run.rc, run.plan, chunk, run.rules, run.options.signal, log);
  const key = listing.date === null ? null : daysFromCivil(listing.date);
  const found = files.find((f) => (f.date === null ? null : daysFromCivil(f.date)) === key);
  if (found === undefined) throw unexpectedListing();
  return found.url;
}

/** Download one file, retrying on the errors handled below (3 tries in all, fresh link where needed). */
async function downloadWithRetry(
  run: Run,
  first: Listing,
  target: string,
  name: string,
  file?: { k: number; m: number },
): Promise<AttemptResult> {
  const deadlineAt = Date.now() + run.options.fileTimeoutMs;
  let url = first.url;
  let refetched403 = false;
  // The tags of the DEBUG lines: this file, and the listing request it came from.
  const tags = (tryNo: number): HttpLogContext | undefined =>
    run.debug ? { ...(run.seg ? { seg: run.seg } : {}), ...(file ? { file } : {}), tryNo } : undefined;
  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptDownload(run, url, target, name, deadlineAt, tags(attempt));
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || run.options.signal?.aborted) throw err;
      const code = err instanceof SSIError ? String(err.code) : '';
      if (err instanceof ForbiddenError && code === CODE_TOKEN_DENIED && !refetched403) {
        refetched403 = true;
        url = await freshLink(run, first, tags(attempt + 1));
      } else if (err instanceof RateLimitError && code === CODE_TOO_MANY_DOWNLOADS) {
        const wait = err.retryAfterMs ? err.retryAfterMs : 1000 * 2 ** (attempt - 1);
        if (wait > MAX_RATE_WAIT_MS) throw err;
        await run.rc.waitBeforeRetry(wait, run.options.signal); // same link: the token is not used yet
        checkCancelled(run.options.signal);
      } else if (err instanceof APIError && err.statusCode === 503 && code === CODE_TOKEN_UNAVAILABLE) {
        await run.rc.waitBeforeRetry(500 * 2 ** (attempt - 1), run.options.signal);
        checkCancelled(run.options.signal);
        url = await freshLink(run, first, tags(attempt + 1));
      } else if (err instanceof APIError && code === CODE_INTERRUPTED) {
        url = await freshLink(run, first, tags(attempt + 1));
      } else {
        throw err;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Destination and file names
// ---------------------------------------------------------------------------

/** Create `destDir` if needed and return its canonical absolute path (symlinks resolved). */
async function prepareDestDir(destDir: string): Promise<string> {
  const unusable = (): ValidationError => new ValidationError('destDir cannot be used as a download directory');
  const resolved = path.resolve(destDir);
  try {
    const st = await fs.stat(resolved).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (st !== null && !st.isDirectory()) throw unusable();
    if (st === null) await fs.mkdir(resolved, { recursive: true });
    const base = await fs.realpath(resolved);
    await fs.access(base, fsConstants.W_OK);
    return base;
  } catch (err) {
    throw err instanceof ValidationError ? err : unusable();
  }
}

function fileName(symbol: string, timeframe: Timeframe, daily: boolean, date: Civil | null): string {
  if (daily || date === null) return `${symbol}.parquet`;
  if (timeframe === Timeframe.MINUTE_15) return `${symbol}_15m_${pad(date.m, 2)}${pad(date.y, 4)}.parquet`;
  return `${symbol}_1m_${pad(date.d, 2)}${pad(date.m, 2)}${pad(date.y, 4)}.parquet`;
}

/** The target path: `base` + a built name, checked to stay directly inside `base`. */
async function containedTarget(base: string, name: string): Promise<string> {
  const target = path.join(base, name);
  const inside =
    /^[A-Za-z0-9_.]+$/.test(name) &&
    !name.includes('..') &&
    path.relative(base, target) === name &&
    (await fs.realpath(path.dirname(target))) === base;
  if (!inside) throw new SSIError('Destination path is outside destDir', { code: 'DEST_OUTSIDE' });
  return target;
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

async function processFile(run: Run, listing: Listing, file?: { k: number; m: number }): Promise<OhlcFile> {
  const { plan, options } = run;
  const name = fileName(plan.symbol, plan.timeframe, plan.daily, listing.date);
  const target = await containedTarget(run.base, name);
  const period = periodOf(plan.timeframe, listing.date);
  const result = (size: number, alreadyExisted: boolean): OhlcFile => ({
    path: target,
    symbol: plan.symbol,
    timeframe: plan.timeframe,
    periodStart: period === null ? null : fmtIso(period.start),
    periodEnd: period === null ? null : fmtIso(period.end),
    sizeBytes: size,
    alreadyExisted,
  });

  let st: Stats | null;
  try {
    st = await lstatOrNull(target);
  } catch (err) {
    throw fsFailure(err);
  }
  if (st !== null) {
    // A symlink or directory is never skipped silently; with overwrite a symlink is replaced itself.
    if (!st.isFile() && !(options.overwrite && st.isSymbolicLink())) {
      throw new ValidationError('Destination exists and is not a regular file');
    }
    if (st.isFile() && !options.overwrite) {
      run.logger.debug('Skipped a file: already exists');
      return result(st.size, true);
    }
  }
  const done = await downloadWithRetry(run, listing, target, name, file);
  run.logger.debug(`${done.existed ? 'Kept existing' : 'Downloaded'} a file (${done.size} bytes)`);
  return result(done.size, done.existed);
}

async function execute(rc: RestClient, plan: Plan, destDir: string, options: Options): Promise<OhlcFile[]> {
  const logger = createLogger('ssi_sdk.services.ohlc_download', rc.getConfig().logLevel);
  const base = await prepareDestDir(destDir);
  const run: Run = { rc, plan, options, rules: linkRulesFor(rc), base, logger, debug: isDebugLevel(rc.getConfig().logLevel) };
  const done = new Map<number | null, OhlcFile>();
  const chunks: Array<Chunk | undefined> = plan.daily ? [undefined] : plan.chunks;
  for (const [index, chunk] of chunks.entries()) {
    if (run.debug) run.seg = { i: index + 1, n: chunks.length };
    const listing = await listFiles(
      rc,
      plan,
      chunk,
      run.rules,
      options.signal,
      run.debug ? { seg: run.seg } : undefined,
    );
    logger.debug(`${listing.length} file(s) listed`);
    // A week on the border of two pieces comes back in both listings: one download only. The DEBUG
    // tags count the files of this piece without the ones an earlier piece already returned.
    const keyOf = (item: Listing): number | null => (item.date === null ? null : daysFromCivil(item.date));
    const fresh = listing.filter((item) => !done.has(keyOf(item)));
    for (const [position, item] of fresh.entries()) {
      const key = keyOf(item);
      if (done.has(key)) continue;
      checkCancelled(options.signal);
      done.set(key, await processFile(run, item, run.debug ? { k: position + 1, m: fresh.length } : undefined));
    }
  }
  return [...done.values()].sort((a, b) => (a.periodStart ?? '').localeCompare(b.periodStart ?? ''));
}

// ---------------------------------------------------------------------------
// Public entry points (called by MarketDataService)
// ---------------------------------------------------------------------------

export async function downloadOhlcByRange(
  rc: RestClient,
  symbol: string,
  timeframe: Timeframe | string,
  fromDate: string,
  toDate: string,
  destDir: string,
  options?: OhlcDownloadOptions,
): Promise<OhlcFile[]> {
  const opts = checkOptions(options);
  const [from, to] = checkRange(fromDate, toDate, 'fromDate', 'toDate');
  const plan = buildRangePlan(symbol, timeframe, from, to, opts);
  return execute(rc, plan, checkDestDir(destDir), opts);
}

export async function downloadOhlcByDate(
  rc: RestClient,
  symbol: string,
  timeframe: Timeframe | string,
  date: string,
  destDir: string,
  options?: OhlcDownloadOptions,
): Promise<OhlcFile[]> {
  const opts = checkOptions(options);
  const [from, to] = checkRange(date, date, 'date', 'date');
  const plan = buildRangePlan(symbol, timeframe, from, to, opts);
  return execute(rc, plan, checkDestDir(destDir), opts);
}

export async function downloadOhlcByYear(
  rc: RestClient,
  symbol: string,
  timeframe: Timeframe | string,
  year: number,
  destDir: string,
  options?: OhlcDownloadOptions,
): Promise<OhlcFile[]> {
  const opts = checkOptions(options);
  const today = todayVn();
  if (typeof year !== 'number' || !Number.isSafeInteger(year) || year < 1 || year > 9999 || year > today.y) {
    throw new ValidationError(`year must be an integer from 1 to the current year, got ${shown(year)}`);
  }
  const from: Civil = { y: year, m: 1, d: 1 };
  const endOfYear: Civil = { y: year, m: 12, d: 31 };
  const to = daysFromCivil(endOfYear) <= daysFromCivil(today) ? endOfYear : today;
  const plan = buildRangePlan(symbol, timeframe, from, to, opts);
  return execute(rc, plan, checkDestDir(destDir), opts);
}

export async function downloadOhlcDailyHistory(
  rc: RestClient,
  symbol: string,
  destDir: string,
  options?: OhlcDownloadOptions,
): Promise<OhlcFile[]> {
  const opts = checkOptions(options);
  const plan: Plan = { symbol: checkSymbol(symbol), timeframe: Timeframe.DAY_1, daily: true, chunks: [] };
  return execute(rc, plan, checkDestDir(destDir), opts);
}
