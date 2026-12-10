/**
 * Debug lines for REST calls: one request line and one response line per HTTP request, with every
 * sensitive value masked BEFORE it reaches the logger.
 *
 * Rules, in short:
 * - Nothing here runs unless the SDK log level is DEBUG (the caller checks `isDebugLevel` first).
 * - Masking is one linear pass over the text. No regex with nested or ambiguous repetition, no recursion
 *   on the depth of untrusted JSON (an explicit stack walks it; depth above 64 fails closed).
 * - Fail closed: any error, the time budget or a too deep JSON gives a fixed text, never a raw value.
 * - Nothing thrown here may reach the caller of the SDK: every public method swallows its own errors.
 */
import { performance } from 'node:perf_hooks';

export const REDACTED = '[redacted]';
const AUTH_BODY = '[redacted: auth body]';
const BODY_FAILED = '[redacted: unable to log body]';
const HEADERS_FAILED = '[redacted: unable to log headers]';
const QUERY_FAILED = '[redacted: unable to log query]';

/** Longest `query`, `headers` or `body` text in a line, in UTF-8 bytes (cut after masking). */
const MAX_FIELD_BYTES = 4096;
/** A body above this is not scanned at all. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_JSON_DEPTH = 64;
/** Time allowed for the masking of one line; past it the field fails closed. */
const BUDGET_MS = 250;
/** A word longer than this is judged by its head and tail only (keeps the cost flat). */
const LONG_WORD = 96;

export const DOWNLOAD_LOG_PATH = '/api/v3/data/download';
const AUTH_PATH_PREFIX = '/api/v3/auth/';
const TRADING_PATH_PREFIX = '/api/v3/trading/';

// ---------------------------------------------------------------------------
// What is masked (one place, so the list can grow without touching the logic)
// ---------------------------------------------------------------------------

/**
 * A key (header, query, JSON, `name=value` in text) whose normalized name (lower case, letters and digits
 * only) CONTAINS one of these has its whole value replaced. Matching a substring is deliberate: it errs on
 * the side of masking too much (`mapping` holds `pin`), never too little.
 */
const FULL_KEY_RE =
  /password|passwd|secret|token|key|signature|otp|pin|session|authorization|cookie|datalink|transactionid|idnumber|identity|idcard|passport|cccd|cmnd|clientid|deviceid|username|accountname/;

/** Keys that hold an account number: only the last 3 characters are kept (see `maskAccount`). */
const ACCOUNT_KEYS = new Set([
  'account',
  'accountno',
  'accountnumber',
  'accountid',
  'acctno',
  'accounts',
  'accountnos',
  'accountnumbers',
]);
const ACCOUNT_KEY_PART = 'custody';

/** In the request body of a trading call, `code` is the OTP (in a response it is a status code). */
const OTP_REQUEST_KEY = 'code';

/** Headers whose value may be shown (compared in lower case). Every other header shows its name only. */
const SAFE_HEADERS = new Set([
  'content-type',
  'content-length',
  'accept',
  'accept-language',
  'user-agent',
  'retry-after',
  'date',
  'connection',
  'transfer-encoding',
  'content-encoding',
  'cache-control',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
]);
/** Request/trace id headers a server may send: shown only when the value looks like a plain id. */
const ID_HEADERS = new Set(['x-request-id', 'x-correlation-id', 'x-trace-id', 'traceparent']);
const PLAIN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_HEADER_VALUE = 256;
const MAX_HEADERS = 200;

const KIND_NONE = 0;
const KIND_FULL = 1;
const KIND_ACCOUNT = 2;

/** True when the SDK log level (the same text the logger reads) is DEBUG. */
export function isDebugLevel(level: unknown): boolean {
  return String(level).toUpperCase() === 'DEBUG';
}

// ---------------------------------------------------------------------------
// Context carried from the OHLC download to the REST client (tags and try counter)
// ---------------------------------------------------------------------------

/**
 * Where a request sits in an OHLC download.
 *
 * @internal Not part of the public API.
 */
export interface HttpLogContext {
  /** Listing request `i` of `n`. */
  seg?: { i: number; n: number };
  /** File `k` of `m` (of the listing the file came from). */
  file?: { k: number; m: number };
  /** The try number of the first HTTP request made for this call (1 when absent). */
  tryNo?: number;
}

function tagText(ctx: HttpLogContext | undefined): string {
  if (ctx === undefined) return '';
  let out = '';
  const { seg, file } = ctx;
  if (seg && Number.isSafeInteger(seg.i) && Number.isSafeInteger(seg.n)) out += `[seg ${seg.i}/${seg.n}]`;
  if (file && Number.isSafeInteger(file.k) && Number.isSafeInteger(file.m)) out += `[file ${file.k}/${file.m}]`;
  return out === '' ? '' : `${out} `;
}

function tryText(tryNo: number): string {
  return Number.isSafeInteger(tryNo) && tryNo >= 2 ? ` try=${tryNo}` : '';
}

// ---------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------

class FailClosed extends Error {}

/** Carries the time budget and the literal values to remove (known secrets, account numbers of the call). */
class Redactor {
  readonly literals: Array<[string, string]> = [];
  /** Account numbers met in the request: the response may echo them. */
  readonly found: string[];
  private readonly deadline = performance.now() + BUDGET_MS;

  constructor(secrets: readonly string[], accounts: string[]) {
    this.found = accounts;
    for (const s of secrets) {
      if (s.length < 8) continue;
      this.literals.push([s, REDACTED]);
      const enc = encodeURIComponent(s);
      if (enc !== s) this.literals.push([enc, REDACTED]);
    }
    for (const a of accounts) {
      if (a.length >= 5 && a.length <= 64) this.literals.push([a, maskAccount(a)]);
    }
  }

  check(): void {
    if (performance.now() > this.deadline) throw new FailClosed();
  }

  noteAccount(value: string): void {
    if (value.length >= 5 && value.length <= 64 && this.found.length < 100 && !this.found.includes(value)) {
      this.found.push(value);
    }
  }
}

// Whitespace and control characters (incl. NBSP and the Unicode spaces) become one space; format characters
// (zero-width, bidi marks, BOM, soft hyphen) are removed, so that none of them can split a pattern.
// eslint-disable-next-line no-control-regex
const NEEDS_NORMALIZE = /[^\x20-\x7e]/;
const FORMAT_CHARS_RE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
// eslint-disable-next-line no-control-regex
const SPACE_CHARS_RE = /[\u0000-\u001f\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g;
// eslint-disable-next-line no-control-regex
const NON_ASCII_RE = /[^\u0000-\u007f]/;

function normalizeText(text: string): string {
  if (!NEEDS_NORMALIZE.test(text)) return text;
  let out = text.replace(FORMAT_CHARS_RE, '');
  if (NON_ASCII_RE.test(out)) out = out.normalize('NFKC').replace(FORMAT_CHARS_RE, '');
  return out.replace(SPACE_CHARS_RE, ' ');
}

/** Keep the last 3 characters; the fixed `***` does not show the real length. Up to 3 characters: all masked. */
function maskAccount(value: string): string {
  const text = normalizeText(value);
  if (text.length > 64) return REDACTED;
  const chars = Array.from(text);
  if (chars.length <= 3) return REDACTED;
  return `***${chars.slice(-3).join('')}`;
}

const kindCache = new Map<string, number>();
// A longer key is classified each time and not kept: the cache must not hold a body-sized string.
const MAX_CACHED_KEY = 128;
// Characters `skipFiller` may read between two budget checks.
const FILLER_CHECK_EVERY = 0x10000;

function kindOfNormalized(normalized: string): number {
  if (FULL_KEY_RE.test(normalized)) return KIND_FULL;
  if (ACCOUNT_KEYS.has(normalized) || normalized.includes(ACCOUNT_KEY_PART)) return KIND_ACCOUNT;
  return KIND_NONE;
}

const NOT_ALNUM_RE = /[^a-z0-9]/g;

function keyKind(key: string, requestCode: boolean): number {
  const cacheable = key.length <= MAX_CACHED_KEY;
  let kind = cacheable ? kindCache.get(key) : undefined;
  if (kind === undefined) {
    const lower = (NON_ASCII_RE.test(key) ? key.normalize('NFKC') : key).toLowerCase();
    kind = kindOfNormalized(lower.replace(NOT_ALNUM_RE, ''));
    if (cacheable) {
      if (kindCache.size > 2048) kindCache.clear();
      kindCache.set(key, kind);
    }
  }
  if (kind === KIND_NONE && requestCode && key.length === 4 && key.toLowerCase() === OTP_REQUEST_KEY) return KIND_FULL;
  return kind;
}

const isWord = (c: number): boolean =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;

const wordKindCache = new Map<string, number>();

function wordKind(probe: string): number {
  let kind = wordKindCache.get(probe);
  if (kind === undefined) {
    kind = kindOfNormalized(probe.replace(/[_-]/g, ''));
    if (wordKindCache.size > 2048) wordKindCache.clear();
    wordKindCache.set(probe, kind);
  }
  return kind;
}

/**
 * Mask secrets inside free text (already normalized): `Bearer <value>` and `Basic <value>` (also repeated),
 * `Authorization: <scheme> <credentials>`, `name=value`,
 * `name: value`, `"name":"value"`, `name%3Dvalue` for a sensitive name, the query and fragment of a URL,
 * and JWT-shaped strings. One pass: the cursor only moves forward and every character is read a bounded
 * number of times.
 */
function maskPatterns(text: string, r: Redactor): string {
  const n = text.length;
  let out = '';
  let copied = 0;
  let i = 0;
  let steps = 0;

  const bearerAt = (p: number): number => {
    // End of a `Bearer` or `Basic` word starting at p, or -1.
    if (p + 5 > n) return -1;
    const head = text.slice(p, p + 6).toLowerCase();
    const len = head === 'bearer' ? 6 : head.startsWith('basic') ? 5 : 0;
    if (len === 0 || p + len > n) return -1;
    return p + len < n && isWord(text.charCodeAt(p + len)) ? -1 : p + len;
  };

  const tryBearer = (end: number): number => {
    let at = end;
    let j = at;
    for (;;) {
      j = at;
      while (j < n && (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 58 || text.charCodeAt(j) === 61)) j++;
      // No value after the last `Bearer` word: nothing to mask, and the run is not scanned again.
      if (j === at || j >= n) return at;
      const next = bearerAt(j);
      if (next < 0) break;
      at = next;
    }
    let k = j;
    while (k < n && text.charCodeAt(k) !== 32) k++;
    out += `${text.slice(copied, end)} ${REDACTED}`;
    copied = k;
    return k;
  };

  const tryUrl = (end: number): number => {
    const head = text.slice(end, end + 9).toLowerCase();
    let p: number;
    if (head.startsWith('://')) p = end + 3;
    else if (head.startsWith(':\\/\\/')) p = end + 5;
    else if (head.startsWith('%3a%2f%2f')) p = end + 9;
    else return -1;
    let k = p;
    let marker = -1;
    let at = -1;
    let pathStarted = false;
    while (k < n) {
      const c = text.charCodeAt(k);
      if (c === 32 || c === 34 || c === 39 || c === 60 || c === 62) break;
      if (c === 92 && (text.charCodeAt(k + 1) === 34 || text.charCodeAt(k + 1) === 39)) break;
      if (marker < 0) {
        const c1 = text.charCodeAt(k + 1);
        const c2 = text.charCodeAt(k + 2) | 32;
        if (c === 63 || c === 35) marker = k;
        else if (c === 37 && c1 === 51 && c2 === 102) marker = k; // %3F
        else if (c === 37 && c1 === 50 && c2 === 51) marker = k; // %23
        else if (!pathStarted) {
          if (c === 64) at = k;
          else if (c === 47 || c === 92 || (c === 37 && c1 === 50 && c2 === 102)) pathStarted = true;
        }
      }
      k++;
    }
    if (marker < 0 && at < 0) return k;
    const stop = marker < 0 ? k : marker;
    const middle = at >= 0 ? `${REDACTED}@${text.slice(at + 1, stop)}` : text.slice(p, stop);
    out += text.slice(copied, p) + middle + (marker >= 0 ? `?${REDACTED}` : '');
    copied = k;
    return k;
  };

  const tryJwt = (start: number, end: number): number => {
    if (text.charCodeAt(end) !== 46) return -1;
    let e2 = end + 1;
    while (e2 < n && isWord(text.charCodeAt(e2))) e2++;
    if (e2 - end - 1 < 8 || text.charCodeAt(e2) !== 46) return -1;
    let e3 = e2 + 1;
    while (e3 < n && isWord(text.charCodeAt(e3))) e3++;
    if (e3 - e2 - 1 < 8) return -1;
    out += text.slice(copied, start) + REDACTED;
    copied = e3;
    return e3;
  };

  // Characters read by `skipFiller` since the last time budget check. A word followed by `/*` rereads the text up
  // to the closing `*/` (or to the end), so the budget is checked by the amount read, not only by the word count.
  let filler = 0;

  const skipFiller = (p: number, beforeSeparator: boolean): number => {
    let k = p;
    for (;;) {
      const c = text.charCodeAt(k);
      if (c === 32 || (beforeSeparator ? c === 44 : c === 58 || c === 61)) k++;
      else if (c === 47 && text.charCodeAt(k + 1) === 42) {
        const close = text.indexOf('*/', k + 2);
        if (close < 0) {
          k = n;
          break;
        }
        k = close + 2;
      } else break;
    }
    filler += k - p;
    if (filler >= FILLER_CHECK_EVERY) {
      filler = 0;
      r.check();
    }
    return k;
  };

  const tryPair = (end: number, kind: number, credentials: boolean): number => {
    let j = end;
    let q = 0;
    while (j < n && q < 3) {
      const c = text.charCodeAt(j);
      if (c === 34 || c === 39 || c === 92) {
        j++;
        q++;
      } else break;
    }
    while (j < n && text.charCodeAt(j) === 32) j++;
    const afterName = j;
    // Filler a broken text may carry between the name and its value: commas and `/* */` before the
    // separator; more separators and `/* */` after it.
    j = skipFiller(j, true);
    const sep = text.charCodeAt(j);
    if (sep === 58 || sep === 61) j++;
    else if (sep === 37 && text.charCodeAt(j + 1) === 51 && (text.charCodeAt(j + 2) | 32) === 100) j += 3;
    else if (q > 0 && (text.charCodeAt(afterName) === 34 || text.charCodeAt(afterName) === 39)) j = afterName;
    else return -1;
    j = skipFiller(j, false);
    if (j >= n) return n;
    // `token: Bearer value`: the Bearer rule masks the value, the word after it is not a value.
    const bearerEnd = bearerAt(j);
    if (bearerEnd >= 0 && bearerEnd < n && [32, 58, 61].includes(text.charCodeAt(bearerEnd))) return -1;

    const first = text.charCodeAt(j);
    let valueStart = j;
    let valueEnd: number;
    let quote = 0;
    let escaped = false;
    if (first === 34 || first === 39) {
      quote = first;
      valueStart = j + 1;
    } else if (first === 92 && (text.charCodeAt(j + 1) === 34 || text.charCodeAt(j + 1) === 39)) {
      quote = text.charCodeAt(j + 1);
      escaped = true;
      valueStart = j + 2;
    }
    if (quote !== 0) {
      let k = valueStart;
      while (k < n) {
        const c = text.charCodeAt(k);
        if (escaped) {
          if (c === 92 && text.charCodeAt(k + 1) === quote) break;
          k++;
        } else if (c === 92) k += 2;
        else if (c === quote) break;
        else k++;
      }
      valueEnd = Math.min(k, n);
    } else if (first === 123 || first === 91) {
      let depth = 0;
      let k = j;
      while (k < n) {
        const c = text.charCodeAt(k);
        if (c === 123 || c === 91) depth++;
        else if (c === 125 || c === 93) {
          depth--;
          if (depth === 0) {
            k++;
            break;
          }
        }
        k++;
      }
      valueEnd = k;
      kind = KIND_FULL;
    } else {
      let k = j;
      while (k < n) {
        const c = text.charCodeAt(k);
        // space & " ' ; , ) } ]
        if (c === 32 || c === 38 || c === 34 || c === 39 || c === 59 || c === 44 || c === 41 || c === 125 || c === 93) break;
        k++;
      }
      valueEnd = k;
      if (credentials) {
        // `Authorization: Digest a="b", c="d"`: the scheme word is followed by its credentials.
        for (;;) {
          let s = valueEnd;
          while (s < n && text.charCodeAt(s) === 32) s++;
          if (s === valueEnd || s >= n) break;
          while (s < n && text.charCodeAt(s) !== 32) s++;
          valueEnd = s;
          if (text.charCodeAt(s - 1) !== 44) break;
        }
      }
    }
    if (valueEnd <= valueStart) return Math.max(valueEnd, valueStart);
    const value = text.slice(valueStart, valueEnd);
    if (kind === KIND_ACCOUNT) r.noteAccount(value);
    out += text.slice(copied, valueStart) + (kind === KIND_ACCOUNT ? maskAccount(value) : REDACTED);
    copied = valueEnd;
    return valueEnd;
  };

  while (i < n) {
    if ((++steps & 0x3fff) === 0) r.check();
    if (!isWord(text.charCodeAt(i))) {
      i++;
      continue;
    }
    let e = i + 1;
    while (e < n && isWord(text.charCodeAt(e))) e++;
    const len = e - i;
    const probe =
      len <= LONG_WORD
        ? text.slice(i, e).toLowerCase()
        : `${text.slice(i, i + 48)}_${text.slice(e - 48, e)}`.toLowerCase();
    let next = -1;
    if ((len === 6 && probe === 'bearer') || (len === 5 && probe === 'basic')) next = tryBearer(e);
    else if ((len === 4 || len === 5) && (probe === 'http' || probe === 'https')) next = tryUrl(e);
    else {
      const kind = wordKind(probe);
      if (kind !== KIND_NONE) next = tryPair(e, kind, probe.includes('authorization'));
      if (next < 0 && len >= 8) next = tryJwt(i, e);
    }
    i = next >= 0 ? Math.max(next, e) : e;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

function removeLiterals(value: string, r: Redactor): string {
  let text = value;
  for (const [literal, replacement] of r.literals) {
    if (text.includes(literal)) text = text.split(literal).join(replacement);
  }
  return text;
}

const markCount = (text: string): number => text.split(REDACTED).length + text.split('***').length;

/**
 * Normalize, remove the known literal values, then mask by pattern. A text that holds escapes (` `, `%20`,
 * `+`...) is also masked in its decoded form (up to 3 layers); that form is shown only when the scan finds a
 * value there that the plain scan missed, so an ordinary text keeps its shape.
 */
function maskString(value: string, r: Redactor): string {
  const text = removeLiterals(normalizeText(value), r);
  const plain = maskPatterns(text, r);
  if (!/[%+\\]/.test(text)) return plain;
  const decoded = removeLiterals(decodeLayers(text, r), r);
  if (decoded === text) return plain;
  const masked = maskPatterns(decoded, r);
  return masked !== decoded && markCount(masked) > markCount(plain) ? masked : plain;
}

const PLAIN_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;

function printableKey(key: string, r: Redactor): string {
  return PLAIN_KEY_RE.test(key) ? key : maskString(key, r);
}

/** Throws `FailClosed` when the text nests `[` or `{` deeper than the limit (strings are skipped). */
function assertDepth(text: string, r: Redactor): void {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    if ((i & 0xffff) === 0xffff) r.check();
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
    } else if (c === 34) inString = true;
    else if (c === 123 || c === 91) {
      if (++depth > MAX_JSON_DEPTH) throw new FailClosed();
    } else if (c === 125 || c === 93) {
      if (depth > 0) depth--;
    }
  }
}

type Frame = [source: object, target: object, accountArray: boolean];

/** How many times a string value that is itself JSON is parsed again (JSON in JSON in JSON...). */
const MAX_NESTED_PARSE = 5;

/**
 * A string value that is itself a JSON object or array (a body wrapped in a field) is parsed again and masked
 * by key; otherwise, or when it does not parse, it is masked as text. The re-parsed form is shown only when
 * something was masked in it.
 */
function maskStringValue(value: string, r: Redactor, requestCode: boolean, level: number): string {
  if (level < MAX_NESTED_PARSE && value.length >= 2) {
    const trimmed = value.trimStart();
    const first = trimmed.charCodeAt(0);
    if (first === 123 || first === 91) {
      assertDepth(trimmed, r);
      let parsed: unknown;
      let valid = true;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        valid = false;
      }
      if (valid) {
        const shown = JSON.stringify(redactTree(parsed, r, requestCode, level + 1)) ?? '';
        if (shown !== JSON.stringify(parsed)) return shown;
      }
    }
  }
  return maskString(value, r);
}

/** Copy of a parsed JSON value with every sensitive value masked. An explicit stack, no recursion on its depth. */
function redactTree(root: unknown, r: Redactor, requestCode: boolean, level = 0): unknown {
  const leaf = (value: unknown, kind: number): unknown => {
    if (kind === KIND_FULL) return REDACTED;
    if (typeof value === 'string') {
      if (kind === KIND_ACCOUNT) {
        r.noteAccount(value);
        return maskAccount(value);
      }
      return maskStringValue(value, r, requestCode, level);
    }
    if (typeof value === 'number' && kind === KIND_ACCOUNT) {
      r.noteAccount(String(value));
      return maskAccount(String(value));
    }
    return value;
  };
  if (typeof root !== 'object' || root === null) return leaf(root, KIND_NONE);
  const top: object = Array.isArray(root) ? [] : {};
  const stack: Frame[] = [[root, top, false]];
  let nodes = 0;
  while (stack.length > 0) {
    const [source, target, accountArray] = stack.pop()!;
    if (Array.isArray(source)) {
      const dest = target as unknown[];
      for (let idx = 0; idx < source.length; idx++) {
        if ((++nodes & 0x3ff) === 0) r.check();
        const value: unknown = source[idx];
        if (typeof value === 'object' && value !== null) {
          const child: object = Array.isArray(value) ? [] : {};
          dest[idx] = child;
          stack.push([value, child, accountArray]);
        } else dest[idx] = leaf(value, accountArray ? KIND_ACCOUNT : KIND_NONE);
      }
    } else {
      const record = source as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if ((++nodes & 0x3ff) === 0) r.check();
        const kind = keyKind(key, requestCode);
        const value = record[key];
        let shown: unknown;
        if (kind === KIND_FULL) shown = REDACTED;
        else if (typeof value === 'object' && value !== null) {
          const child: object = Array.isArray(value) ? [] : {};
          stack.push([value, child, kind === KIND_ACCOUNT && Array.isArray(value)]);
          shown = child;
        } else shown = leaf(value, kind);
        Object.defineProperty(target, printableKey(key, r), {
          value: shown,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
  }
  return top;
}

/** The lower-case letters and digits of a text: how a key name is compared. */
function lettersOnly(text: string): string {
  return text.toLowerCase().replace(NOT_ALNUM_RE, '');
}

/**
 * A text that is meant to be JSON but does not parse (cut, junk after the value, a stray character after a name).
 * Its structure cannot be trusted, so a value could sit anywhere: when it also holds the name of a sensitive field
 * (also after decoding the escapes) the body is not shown. An account name alone is allowed through only when the
 * text scan masked an account number. Anything else is masked as text.
 */
function maskBrokenJson(text: string, r: Redactor, requestCode: boolean): string {
  const normalized = normalizeText(text);
  const decoded = /[%+\\]/.test(normalized) ? decodeLayers(normalized, r) : normalized;
  const views = decoded === normalized ? [lettersOnly(normalized)] : [lettersOnly(normalized), lettersOnly(decoded)];
  r.check();
  let account = false;
  for (const view of views) {
    if (FULL_KEY_RE.test(view) || (requestCode && view.includes(OTP_REQUEST_KEY))) throw new FailClosed();
    if (view.includes('account') || view.includes(ACCOUNT_KEY_PART)) account = true;
  }
  const masked = maskString(text, r);
  if (account && !masked.includes('***')) throw new FailClosed();
  return masked;
}

/**
 * Body text (JSON or not) with every sensitive value masked. Throws `FailClosed` (or any error) on trouble.
 * A body of a JSON type, or one that starts with `{` or `[`, must parse as JSON; if it does not, see `maskBrokenJson`.
 */
function maskBody(text: string, r: Redactor, requestCode: boolean, jsonType: boolean): string {
  const trimmed = text.trimStart();
  const first = normalizeText(trimmed.slice(0, 64)).trimStart().charCodeAt(0);
  if (jsonType || first === 123 || first === 91) {
    assertDepth(trimmed, r);
    let parsed: unknown;
    let valid = true;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      valid = false;
    }
    if (valid) return JSON.stringify(redactTree(parsed, r, requestCode)) ?? '';
    return maskBrokenJson(text, r, requestCode);
  }
  return maskString(text, r);
}

function isJsonType(headers: Record<string, unknown>): boolean {
  for (const name of Object.keys(headers).slice(0, MAX_HEADERS)) {
    if (name.toLowerCase() !== 'content-type') continue;
    const raw = headers[name];
    return /json/i.test(Array.isArray(raw) ? raw.join(',') : String(raw ?? ''));
  }
  return false;
}

/** Cut to 4096 bytes (on a character boundary) AFTER masking and say how many bytes were left out. */
function capField(text: string): string {
  if (text.length * 3 <= MAX_FIELD_BYTES && text.length <= MAX_FIELD_BYTES) return text;
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= MAX_FIELD_BYTES) return text;
  let cut = MAX_FIELD_BYTES;
  while (cut > 0 && (buf[cut]! & 0xc0) === 0x80) cut--;
  return `${buf.subarray(0, cut).toString('utf8')} [truncated ${buf.length - cut} bytes]`;
}

// eslint-disable-next-line no-control-regex
const LINE_BREAK_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

function oneLine(line: string): string {
  return line.replace(LINE_BREAK_RE, ' ');
}

function safeMethod(method: string): string {
  const upper = String(method).toUpperCase();
  return /^[A-Z]{1,10}$/.test(upper) ? upper : 'X';
}

function errorName(err: unknown): string {
  const named = (err as { constructor?: { name?: unknown } } | null | undefined)?.constructor?.name;
  const name = (err as { name?: unknown } | null | undefined)?.name;
  for (const candidate of [named, name]) {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(candidate) && candidate !== 'Object') return candidate;
  }
  return 'Error';
}

function byteSize(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

// ---------------------------------------------------------------------------
// Headers, path, query
// ---------------------------------------------------------------------------

function headersText(headers: Record<string, unknown>, r: Redactor): string {
  const names = Object.keys(headers)
    .slice(0, MAX_HEADERS)
    .sort((a, b) => {
      const x = a.toLowerCase();
      const y = b.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
  const entries: Array<[string, string]> = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    const raw = headers[name];
    const value = Array.isArray(raw) ? raw.join(', ') : String(raw ?? '');
    let shown: string;
    if (lower === 'authorization') shown = /^\s*bearer\b/i.test(value) ? `Bearer ${REDACTED}` : REDACTED;
    else if (SAFE_HEADERS.has(lower)) shown = maskString(value.slice(0, MAX_HEADER_VALUE), r);
    else if (ID_HEADERS.has(lower) && PLAIN_ID_RE.test(value)) shown = value;
    else shown = REDACTED;
    entries.push([name.replace(/[^\x21-\x7e]/g, '?').slice(0, 100), shown]);
  }
  return capField(JSON.stringify(Object.fromEntries(entries)));
}

function pathText(path: string, r: Redactor): string {
  const cut = path.search(/[?#]/);
  const bare = cut >= 0 ? path.slice(0, cut) : path;
  let text = maskString(bare.slice(0, 1024), r);
  // A value right after an account-like segment (`/account/<no>/...`) is an account number.
  const parts = text.split('/');
  for (let k = 1; k < parts.length; k++) {
    const seg = parts[k - 1]!.toLowerCase().replace(NOT_ALNUM_RE, '');
    if (parts[k]! !== '' && /\d/.test(parts[k]!) && (ACCOUNT_KEYS.has(seg) || seg === 'accounts')) {
      r.noteAccount(parts[k]!);
      parts[k] = maskAccount(parts[k]!);
    }
  }
  text = parts.join('/');
  return text === '' ? '/' : text;
}

/** Longest query value that is decoded and scanned; a longer one is hidden whole. */
const MAX_QUERY_SCAN = 8192;
/** How many times a query value is percent-decoded to look under the encoding. */
const MAX_DECODE_ROUNDS = 3;

const hexValue = (c: number): number =>
  c >= 48 && c <= 57 ? c - 48 : (c | 32) >= 97 && (c | 32) <= 102 ? (c | 32) - 87 : -1;

const hex4 = (text: string, at: number): number => {
  let v = 0;
  for (let k = at; k < at + 4; k++) {
    const h = hexValue(text.charCodeAt(k));
    if (h < 0) return -1;
    v = v * 16 + h;
  }
  return v;
};

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const SIMPLE_ESCAPES: Record<number, string> = { 116: '\t', 110: '\n', 114: '\r', 98: '\b', 102: '\f' };

/**
 * One layer of decoding: `+` as a space, `%XX` and `%uXXXX`, and the backslash escapes (`\uXXXX`, `\xNN`, `\"`,
 * `\\`, `\/`, `\t`...). An escape that is broken or unknown is left as it is. Linear. Never throws.
 */
function decodeLenient(text: string, r?: Redactor): string {
  if (!/[%+\\]/.test(text)) return text;
  const n = text.length;
  let out = '';
  let from = 0;
  for (let i = 0; i < n; i++) {
    if (r !== undefined && (i & 0xffff) === 0xffff) r.check();
    const c = text.charCodeAt(i);
    if (c === 43) {
      out += `${text.slice(from, i)} `;
      from = i + 1;
    } else if (c === 37) {
      const c1 = text.charCodeAt(i + 1);
      if ((c1 | 32) === 117) {
        const v = hex4(text, i + 2);
        if (v >= 0) {
          out += text.slice(from, i) + String.fromCharCode(v);
          from = i + 6;
          i += 5;
        }
        continue;
      }
      const hi = hexValue(c1);
      const lo = hexValue(text.charCodeAt(i + 2));
      if (hi < 0 || lo < 0) continue;
      const byte = hi * 16 + lo;
      if (byte < 128) {
        out += text.slice(from, i) + String.fromCharCode(byte);
        from = i + 3;
        i += 2;
        continue;
      }
      // A run of `%XX` bytes above 127 is one UTF-8 text (NBSP is `%C2%A0`); if it is not valid, it stays.
      let end = i;
      const bytes: number[] = [];
      while (end + 2 < n && text.charCodeAt(end) === 37 && bytes.length < 64) {
        const h = hexValue(text.charCodeAt(end + 1));
        const l = hexValue(text.charCodeAt(end + 2));
        if (h < 0 || l < 0 || h * 16 + l < 128) break;
        bytes.push(h * 16 + l);
        end += 3;
      }
      try {
        const decoded = utf8Strict.decode(Uint8Array.from(bytes));
        out += text.slice(from, i) + decoded;
        from = end;
        i = end - 1;
      } catch {
        i = end - 1;
      }
    } else if (c === 92 && i + 1 < n) {
      const e = text.charCodeAt(i + 1);
      let ch: string | undefined;
      let used = 2;
      if (e === 117) {
        const v = hex4(text, i + 2);
        if (v >= 0) {
          ch = String.fromCharCode(v);
          used = 6;
        }
      } else if (e === 120) {
        const hi = hexValue(text.charCodeAt(i + 2));
        const lo = hexValue(text.charCodeAt(i + 3));
        if (hi >= 0 && lo >= 0) {
          ch = String.fromCharCode(hi * 16 + lo);
          used = 4;
        }
      } else if (e === 34 || e === 39 || e === 92 || e === 47) ch = String.fromCharCode(e);
      else ch = SIMPLE_ESCAPES[e];
      if (ch !== undefined) {
        out += text.slice(from, i) + ch;
        from = i + used;
        i += used - 1;
      } else i++;
    }
  }
  return out + text.slice(from);
}

/** Up to 3 layers of `decodeLenient`, each one normalized again (NBSP, zero-width and tabs become plain). */
function decodeLayers(text: string, r?: Redactor): string {
  let current = text;
  for (let round = 0; round < MAX_DECODE_ROUNDS; round++) {
    const next = normalizeText(decodeLenient(current, r));
    if (next === current) break;
    current = next;
  }
  return current;
}

/** True when the text holds `Bearer <v>`, `Basic <v>` or `<sensitive name>=<v>` (or `:`). One pass over the words. */
function holdsCredential(text: string): boolean {
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (!isWord(text.charCodeAt(i))) {
      i++;
      continue;
    }
    let e = i + 1;
    while (e < n && isWord(text.charCodeAt(e))) e++;
    const len = e - i;
    const probe =
      len <= LONG_WORD
        ? text.slice(i, e).toLowerCase()
        : `${text.slice(i, i + 48)}_${text.slice(e - 48, e)}`.toLowerCase();
    let j = e;
    if (probe === 'bearer' || probe === 'basic') {
      while (j < n && (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 58 || text.charCodeAt(j) === 61)) j++;
      if (j > e && j < n) return true;
    } else if (wordKind(probe) !== KIND_NONE) {
      let q = 0;
      while (j < n && q < 3 && [34, 39, 92].includes(text.charCodeAt(j))) {
        j++;
        q++;
      }
      while (j < n && text.charCodeAt(j) === 32) j++;
      if (text.charCodeAt(j) === 58 || text.charCodeAt(j) === 61) {
        j++;
        while (j < n && text.charCodeAt(j) === 32) j++;
        if (j < n) return true;
      }
    }
    i = e;
  }
  return false;
}

/**
 * A query value that carries a credential once decoded (`Bearer%20x`, `token%3Dx`, also encoded twice or more)
 * is hidden whole. Too long a value, or any error: hidden (fail closed).
 */
function queryValueHidden(value: string): boolean {
  try {
    if (value.length > MAX_QUERY_SCAN) return true;
    let text = normalizeText(value);
    for (let round = 0; ; round++) {
      if (holdsCredential(text)) return true;
      if (round >= MAX_DECODE_ROUNDS) return false;
      const next = normalizeText(decodeLenient(text));
      if (next === text) return false;
      text = next;
    }
  } catch {
    return true;
  }
}

/** The query given in the path: every `name=value` whose value holds a credential keeps its name only. */
function pathQueryChecked(pathQuery: string): string {
  const pairs = pathQuery.split('&');
  for (let k = 0; k < pairs.length; k++) {
    const pair = pairs[k]!;
    const eq = pair.indexOf('=');
    if (queryValueHidden(eq >= 0 ? pair.slice(eq + 1) : pair)) pairs[k] = eq >= 0 ? `${pair.slice(0, eq)}=${REDACTED}` : REDACTED;
  }
  return pairs.join('&');
}

function queryText(params: Record<string, unknown> | undefined, pathQuery: string, r: Redactor): string {
  const parts: string[] = [];
  for (const [key, val] of Object.entries(params ?? {})) {
    if (val === undefined || val === null) continue;
    const kind = keyKind(key, false);
    for (const item of Array.isArray(val) ? val : [val]) {
      const name = encodeURIComponent(key);
      if (kind === KIND_FULL) parts.push(`${name}=${REDACTED}`);
      else if (kind === KIND_ACCOUNT) {
        r.noteAccount(String(item));
        parts.push(`${name}=${maskAccount(String(item))}`);
      } else if (queryValueHidden(String(item))) parts.push(`${name}=${REDACTED}`);
      else parts.push(`${name}=${encodeURIComponent(String(item)).replace(/%2F/g, '/')}`);
    }
  }
  if (pathQuery !== '') parts.push(pathQueryChecked(pathQuery));
  if (parts.length === 0) return '-';
  return capField(maskString(parts.join('&'), r).replace(/"/g, '%22'));
}

// ---------------------------------------------------------------------------
// One REST call (request line + response line)
// ---------------------------------------------------------------------------

export interface HttpCallInput {
  method: string;
  /** The path as the caller gave it (no host). */
  path: string;
  params?: Record<string, unknown>;
  /** A plain object (sent as JSON), an already serialised string, or something binary. */
  data?: unknown;
  headers: Record<string, unknown>;
  /** The current secrets of the client (access token, API secret...), removed wherever they appear. */
  secrets: readonly string[];
  context?: HttpLogContext;
  /** The try number of this HTTP request (1 for the first). */
  tryNo: number;
}

type Emit = (line: string) => void;

const TEXTUAL_RE = /json|text|xml|javascript|html|x-www-form-urlencoded/i;

export class HttpCallLog {
  private started = 0;
  private readonly accounts: string[] = [];
  private readonly authPath: boolean;
  private readonly requestCode: boolean;
  private readonly bare: string;
  private readonly pathQuery: string;

  constructor(
    private readonly input: HttpCallInput,
    private readonly emit: Emit,
  ) {
    const lowered = String(input.path).toLowerCase();
    this.authPath = lowered.startsWith(AUTH_PATH_PREFIX);
    this.requestCode = lowered.startsWith(TRADING_PATH_PREFIX);
    const cut = String(input.path).search(/[?#]/);
    this.bare = cut >= 0 ? String(input.path).slice(0, cut) : String(input.path);
    this.pathQuery = cut >= 0 && input.path.charAt(cut) === '?' ? input.path.slice(cut + 1).split('#')[0]! : '';
  }

  private redactor(): Redactor {
    return new Redactor(this.input.secrets, this.accounts);
  }

  private safe(run: () => string | undefined): void {
    try {
      const line = run();
      if (line !== undefined) this.emit(oneLine(line));
    } catch {
      // Logging must never change what the caller sees.
    }
  }

  private field(run: () => string, failed: string): string {
    try {
      return run();
    } catch {
      return failed;
    }
  }

  private requestBody(r: Redactor): { text: string; size: number } {
    const data = this.input.data;
    if (data === undefined || data === null) return { text: '-', size: 0 };
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const size = data.byteLength;
      return { text: this.authPath ? AUTH_BODY : `[binary ${size} bytes]`, size };
    }
    if (typeof data === 'object' && typeof (data as { pipe?: unknown }).pipe === 'function') {
      return { text: this.authPath ? AUTH_BODY : '[stream]', size: 0 };
    }
    const text = typeof data === 'string' ? data : (JSON.stringify(data) ?? '');
    const size = byteSize(text);
    if (this.authPath) return { text: AUTH_BODY, size };
    if (size === 0) return { text: '-', size };
    if (size > MAX_BODY_BYTES) return { text: `[body skipped: ${size} bytes]`, size };
    const jsonType = typeof data !== 'string' || isJsonType(this.input.headers);
    return { text: capField(maskBody(text, r, this.requestCode, jsonType)), size };
  }

  /** Emit the request line. Call right before the HTTP request is sent; the clock for `ms` starts after it. */
  request(): void {
    this.safe(() => {
      const r = this.redactor();
      const path = this.field(() => pathText(this.bare, r), REDACTED);
      const query = this.field(() => queryText(this.input.params, this.pathQuery, r), QUERY_FAILED);
      const headers = this.field(() => headersText(this.input.headers, r), HEADERS_FAILED);
      let size = 0;
      const body = this.field(() => {
        const result = this.requestBody(r);
        size = result.size;
        return result.text;
      }, BODY_FAILED);
      return (
        `--> ${tagText(this.input.context)}${safeMethod(this.input.method)} ${path} query=${query === '-' ? '-' : `"${query}"`}` +
        ` headers=${headers} body=${body} size=${size}${tryText(this.input.tryNo)}`
      );
    });
    this.started = Date.now();
  }

  /** Emit the response line, once the body has been read. */
  response(status: number, headers: Record<string, string>, data: unknown): void {
    const ms = Date.now() - this.started;
    this.safe(() => {
      const r = this.redactor();
      const path = this.field(() => pathText(this.bare, r), REDACTED);
      const head = this.field(() => headersText(headers, r), HEADERS_FAILED);
      let size = 0;
      const body = this.field(() => {
        if (data === undefined || data === null) return '-';
        if (typeof data === 'string') {
          size = byteSize(data);
          if (this.authPath) return AUTH_BODY;
          if (size === 0) return '-';
          const type = headers['content-type'];
          if (type !== undefined && !TEXTUAL_RE.test(type)) return `[binary ${size} bytes]`;
          if (size > MAX_BODY_BYTES) return `[body skipped: ${size} bytes]`;
          return capField(maskBody(data, r, false, isJsonType(headers)));
        }
        if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
          size = data.byteLength;
          return this.authPath ? AUTH_BODY : `[binary ${size} bytes]`;
        }
        return this.authPath ? AUTH_BODY : '[stream]';
      }, BODY_FAILED);
      return (
        `<-- ${tagText(this.input.context)}${safeMethod(this.input.method)} ${path} status=${Number(status) | 0}` +
        ` ms=${ms} size=${size} headers=${head} body=${body}${tryText(this.input.tryNo)}`
      );
    });
  }

  /** Emit the response line for a failure with no response (only the error class name is shown). */
  failure(err: unknown): void {
    const ms = Date.now() - this.started;
    this.safe(() => {
      const r = this.redactor();
      const path = this.field(() => pathText(this.bare, r), REDACTED);
      return (
        `<-- ${tagText(this.input.context)}${safeMethod(this.input.method)} ${path} error=${errorName(err)}` +
        ` ms=${ms}${tryText(this.input.tryNo)}`
      );
    });
  }
}

// ---------------------------------------------------------------------------
// One file download (metadata only: no query, no headers, no body, no file name)
// ---------------------------------------------------------------------------

export class DownloadCallLog {
  private started = 0;
  private done = false;

  constructor(
    private readonly context: HttpLogContext | undefined,
    private readonly emit: Emit,
  ) {}

  private tryNo(): number {
    return this.context?.tryNo ?? 1;
  }

  private send(line: string): void {
    try {
      this.emit(oneLine(line));
    } catch {
      // Logging must never change what the caller sees.
    }
  }

  request(): void {
    this.send(`--> ${tagText(this.context)}GET ${DOWNLOAD_LOG_PATH}${tryText(this.tryNo())}`);
    this.started = Date.now();
  }

  /** The response line (once): `size` is the number of bytes received/written, the clock stops now. */
  response(status: number, size: number): void {
    if (this.done) return;
    this.done = true;
    const bytes = Number.isSafeInteger(size) && size >= 0 ? size : 0;
    this.send(
      `<-- ${tagText(this.context)}GET ${DOWNLOAD_LOG_PATH} status=${Number(status) | 0}` +
        ` ms=${Date.now() - this.started} size=${bytes}${tryText(this.tryNo())}`,
    );
  }

  failure(err: unknown): void {
    if (this.done) return;
    this.done = true;
    this.send(
      `<-- ${tagText(this.context)}GET ${DOWNLOAD_LOG_PATH} error=${errorName(err)}` +
        ` ms=${Date.now() - this.started}${tryText(this.tryNo())}`,
    );
  }
}

/** Test seam: the masking of one text, as the log applies it. @internal */
export function maskForLog(text: string, secrets: readonly string[] = []): string {
  return maskString(text, new Redactor(secrets, []));
}
