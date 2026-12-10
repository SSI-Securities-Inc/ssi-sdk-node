import {
  DEFAULT_API_URL,
  DEFAULT_STREAMING_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_RATE_LIMIT_PER_SECOND,
  DEFAULT_TRADING_API_DOMAIN,
  DEFAULT_TRADING_WS_DOMAIN,
  DEFAULT_OTP_POLL_INTERVAL_MS,
  DEFAULT_OTP_POLL_MAX_WAIT_MS,
  MAX_BATCH_ORDERS,
  TRADING_WS_PATH,
} from './constants.js';
import { ConfigurationError, ValidationError } from './exceptions.js';
import { DEFAULT_MAX_GET_RETRIES, MAX_ALLOWED_GET_RETRIES } from './transport/getRetry.js';
import { INSPECT_CUSTOM, mask } from './utils/redact.js';

export interface ConfigOptions {
  /** Client ID for portfolio APIs. */
  clientId?: string;
  /** Base REST API URL. Blank means the default. */
  apiUrl?: string;
  /** WebSocket streaming URL. Blank means the default. */
  streamingUrl?: string;
  /**
   * URL of the trading REST API (orders, FCO, account, portfolio). While it stays at the
   * default it follows `apiUrl` (so changing only `apiUrl` moves trading too); set another
   * host to split them. A bare `host[:port]` gets `https://`. Auth and market data always
   * use `apiUrl`.
   */
  tradingApiDomain?: string;
  /**
   * URL of the trading WebSocket (default `wss://api.ssi.com.vn/ws/v3/trading`).
   * A bare `host[:port]` gets `wss://` and `/ws/v3/trading`; a URL without a path gets the path.
   */
  tradingWsDomain?: string;
  /** API key credential. */
  apiKey?: string;
  /** API secret credential. */
  apiSecret?: string;
  /**
   * Base64-encoded XML RSA private key used to sign trading orders.
   * The XML must follow the .NET `RSAKeyValue` schema:
   * `<RSAKeyValue><Modulus>…</Modulus><D>…</D>…</RSAKeyValue>`
   */
  privateKey?: string;
  /** HTTP / WebSocket request timeout in **milliseconds** (default: 60 000). */
  timeoutMs?: number;
  /**
   * Maximum retry attempts on timeout errors of GET requests (default: 5). A GET's timeout
   * retries also count against `maxGetRetries`, so at most `min(maxRetries, maxGetRetries)` of
   * a GET's retries are timeouts.
   */
  maxRetries?: number;
  /**
   * Base exponential back-off delay in **milliseconds** (default: 2 000) for timeout retries;
   * a single wait is capped at 5 000 ms for a GET.
   */
  retryDelayMs?: number;
  /**
   * How many times a REST **GET** is retried after the first call when it fails transiently:
   * HTTP 502/503/504, a connection error (no HTTP response) or a timeout (default 3, so at most 4
   * calls; 0 turns GET retry off, including the timeout retry; integer 0..10). POST/PUT/DELETE
   * (orders, authentication) are never retried; neither are 4xx, 500, 429 (it has its own wait)
   * or a call cancelled by the caller. undefined or null means the default. Anything else (a
   * negative, a fraction, above 10, a non-number) throws `ValidationError` from the constructor;
   * the value is never echoed.
   */
  maxGetRetries?: number;
  /** Token-bucket rate limit – requests per second (0 = unlimited, default: 10). */
  rateLimitPerSecond?: number;
  /** Most orders in one batch request (default 20). Bigger batches are refused locally. */
  maxBatchOrders?: number;
  /** Proxy URL, e.g. `http://user:pass@host:port` or `socks5://host:port`. */
  proxy?: string;
  /** Optional User-Agent for HTTP requests and order payloads. */
  userAgent?: string;
  /**
   * Opt-in `Accept-Language` header for REST requests (never for the WebSocket). Default
   * undefined = the header is not sent. The server looks for the substring "vi" and otherwise
   * answers in English, so `"vi"` / `"en"` / `"en-US"` are the useful values. One language tag
   * only: ASCII letters, digits and "-", at most 35 characters. An empty string means "not set".
   * Anything else (spaces, control characters, CR/LF, ",", ";", "=", "_", "*", non-ASCII, a
   * non-string) throws `ValidationError` from the constructor; the value is never echoed and is
   * never trimmed or fixed silently.
   */
  acceptLanguage?: string;
  /** Re-open a dropped streaming socket automatically (default true). */
  autoReconnect?: boolean;
  /** **Milliseconds** between Smart OTP approval polls (default 5 000). */
  otpPollIntervalMs?: number;
  /** Total **milliseconds** to keep polling for Smart OTP approval (default 60 000). */
  otpPollMaxWaitMs?: number;
  /** Logging level (DEBUG, INFO, WARNING, ERROR, CRITICAL). */
  logLevel?: string;
  /**
   * Extra hosts the OHLC file download link may point to, each `host` or `host:port` (ASCII; an
   * IPv6 literal in brackets). By default only the host of `apiUrl` is accepted, and an IP literal
   * only when listed here; the access token is sent to no other host. At most 16 entries; empty
   * by default. An entry with a scheme, path, userinfo, whitespace or control character, or a
   * non-string, throws `ValidationError` from the constructor; the value is never echoed.
   */
  downloadHosts?: readonly string[];
}

const OPTION_NAMES: ReadonlySet<string> = new Set([
  'clientId',
  'apiUrl',
  'streamingUrl',
  'tradingApiDomain',
  'tradingWsDomain',
  'apiKey',
  'apiSecret',
  'privateKey',
  'timeoutMs',
  'maxRetries',
  'retryDelayMs',
  'maxGetRetries',
  'rateLimitPerSecond',
  'maxBatchOrders',
  'proxy',
  'userAgent',
  'acceptLanguage',
  'autoReconnect',
  'otpPollIntervalMs',
  'otpPollMaxWaitMs',
  'logLevel',
  'downloadHosts',
]);

const MAX_DOWNLOAD_HOSTS = 16;
const MAX_DOWNLOAD_HOST_LENGTH = 255;
const DOWNLOAD_HOST_RE =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?|[[0-9A-Fa-f:.]{2,45}])(?::[0-9]{1,5})?$/;

/**
 * Validate `downloadHosts`: undefined or null mean none; otherwise an array of at most 16 entries,
 * each `host` or `host:port` (ASCII only). The message is fixed and never contains a value.
 */
function validDownloadHosts(value: unknown): readonly string[] {
  if (value === undefined || value === null) return Object.freeze([]);
  const fail = (): ValidationError =>
    new ValidationError(
      `downloadHosts must be an array of at most ${MAX_DOWNLOAD_HOSTS} entries, each "host" or "host:port" (no scheme, path, userinfo or whitespace)`,
    );
  if (!Array.isArray(value) || value.length > MAX_DOWNLOAD_HOSTS) throw fail();
  const out: string[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > MAX_DOWNLOAD_HOST_LENGTH) throw fail();
    if (!DOWNLOAD_HOST_RE.test(entry)) throw fail();
    const portAt = entry.lastIndexOf(':');
    if (portAt > entry.lastIndexOf(']') && !entry.endsWith(']')) {
      const port = Number(entry.slice(portAt + 1));
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail();
    }
    try {
      if (new URL(`https://${entry}`).hostname === '') throw fail();
    } catch {
      throw fail();
    }
    out.push(entry);
  }
  return Object.freeze(out);
}

const MAX_ACCEPT_LANGUAGE_LENGTH = 35;
const ACCEPT_LANGUAGE_RE = /^[A-Za-z0-9-]+$/;

/**
 * Validate the opt-in `acceptLanguage` option: undefined, null or "" mean "do not send" (returns
 * undefined); otherwise a single language tag (ASCII letters, digits, "-"; at most 35 chars).
 * It goes into an HTTP header, so anything that could split or extend the header is refused. The
 * message is fixed and never contains the value.
 */
function validAcceptLanguage(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (
    typeof value !== 'string' ||
    value.length > MAX_ACCEPT_LANGUAGE_LENGTH ||
    !ACCEPT_LANGUAGE_RE.test(value)
  ) {
    throw new ValidationError(
      `acceptLanguage must be one language tag of ASCII letters, digits and '-', at most ${MAX_ACCEPT_LANGUAGE_LENGTH} characters`,
    );
  }
  return value;
}

/**
 * Validate `maxGetRetries`: undefined or null mean the default (3); otherwise an integer in
 * 0..10. The message is fixed and never contains the value.
 */
function validMaxGetRetries(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_MAX_GET_RETRIES;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_ALLOWED_GET_RETRIES
  ) {
    throw new ValidationError(`maxGetRetries must be an integer between 0 and ${MAX_ALLOWED_GET_RETRIES}`);
  }
  return value;
}

/** Not passed, undefined, null or blank all mean the default. */
function textOrDefault(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

export class Config {
  readonly clientId: string;
  readonly apiUrl: string;
  readonly streamingUrl: string;
  readonly tradingApiDomain: string;
  readonly tradingWsDomain: string;
  readonly apiKey: string;
  readonly apiSecret: string;
  readonly privateKey: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryDelayMs: number;
  /** Retries of a REST GET after the first call (default 3, 0 = off). */
  readonly maxGetRetries: number;
  readonly rateLimitPerSecond: number;
  readonly maxBatchOrders: number;
  readonly proxy?: string;
  readonly userAgent?: string;
  /** Opt-in REST `Accept-Language`; undefined = not sent. */
  readonly acceptLanguage?: string;
  readonly autoReconnect: boolean;
  readonly otpPollIntervalMs: number;
  readonly otpPollMaxWaitMs: number;
  readonly logLevel: string;
  /** Extra hosts the OHLC download link may point to (validated; empty by default). */
  readonly downloadHosts: readonly string[];

  constructor(options: ConfigOptions = {}) {
    const unknown = Object.keys(options).filter((key) => !OPTION_NAMES.has(key));
    if (unknown.length > 0) {
      throw new ConfigurationError(`Unknown Config option(s): ${unknown.join(', ')}`);
    }
    this.clientId = options.clientId ?? '';
    this.apiUrl = textOrDefault(options.apiUrl, DEFAULT_API_URL).replace(/\/+$/, '');
    this.streamingUrl = textOrDefault(options.streamingUrl, DEFAULT_STREAMING_URL);
    this.tradingApiDomain = textOrDefault(options.tradingApiDomain, DEFAULT_TRADING_API_DOMAIN);
    this.tradingWsDomain = textOrDefault(options.tradingWsDomain, DEFAULT_TRADING_WS_DOMAIN);
    this.apiKey = options.apiKey ?? '';
    this.apiSecret = options.apiSecret ?? '';
    this.privateKey = options.privateKey ?? '';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.maxGetRetries = validMaxGetRetries(options.maxGetRetries);
    this.rateLimitPerSecond = options.rateLimitPerSecond ?? DEFAULT_RATE_LIMIT_PER_SECOND;
    this.maxBatchOrders =
      Number.isInteger(options.maxBatchOrders) && (options.maxBatchOrders as number) >= 1
        ? (options.maxBatchOrders as number)
        : MAX_BATCH_ORDERS;
    this.proxy = options.proxy;
    this.userAgent = options.userAgent || undefined;
    this.acceptLanguage = validAcceptLanguage(options.acceptLanguage);
    this.autoReconnect = options.autoReconnect ?? true;
    this.otpPollIntervalMs = options.otpPollIntervalMs ?? DEFAULT_OTP_POLL_INTERVAL_MS;
    this.otpPollMaxWaitMs = options.otpPollMaxWaitMs ?? DEFAULT_OTP_POLL_MAX_WAIT_MS;
    this.logLevel = options.logLevel ?? 'INFO';
    this.downloadHosts = validDownloadHosts(options.downloadHosts);
  }

  /** The options this Config was built from, to derive a changed copy without mutating it. */
  toOptions(): ConfigOptions {
    return {
      clientId: this.clientId,
      apiUrl: this.apiUrl,
      streamingUrl: this.streamingUrl,
      tradingApiDomain: this.tradingApiDomain,
      tradingWsDomain: this.tradingWsDomain,
      apiKey: this.apiKey,
      apiSecret: this.apiSecret,
      privateKey: this.privateKey,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      retryDelayMs: this.retryDelayMs,
      maxGetRetries: this.maxGetRetries,
      rateLimitPerSecond: this.rateLimitPerSecond,
      maxBatchOrders: this.maxBatchOrders,
      proxy: this.proxy,
      userAgent: this.userAgent,
      acceptLanguage: this.acceptLanguage,
      autoReconnect: this.autoReconnect,
      otpPollIntervalMs: this.otpPollIntervalMs,
      otpPollMaxWaitMs: this.otpPollMaxWaitMs,
      logLevel: this.logLevel,
      downloadHosts: this.downloadHosts,
    };
  }

  /**
   * Base URL of the trading REST API: `tradingApiDomain`, or `apiUrl` when that is still the
   * default (so it follows `apiUrl`).
   *
   * A bare `host` or `host:port` becomes `https://host`; a value with `http://` / `https://`
   * keeps its scheme. Any path or trailing slash is dropped.
   *
   * @throws ValidationError if the value has a scheme other than http/https.
   */
  get tradingApiUrl(): string {
    let value = (this.tradingApiDomain || '').trim();
    if (!value || value.replace(/\/+$/, '') === DEFAULT_TRADING_API_DOMAIN) {
      return this.apiUrl.replace(/\/+$/, '');
    }
    if (!value.includes('://')) value = `https://${value}`;
    const sep = value.indexOf('://');
    const scheme = value.slice(0, sep).toLowerCase();
    const rest = value.slice(sep + 3);
    if (scheme !== 'http' && scheme !== 'https') {
      throw new ValidationError(`tradingApiDomain must be http(s), got '${scheme}://'`);
    }
    return `${scheme}://${rest.split('/', 1)[0]}`;
  }

  /**
   * The trading WebSocket URL built from `tradingWsDomain` (always `wss://` for a bare host).
   *
   * `"api.ssi.com.vn"` -> `wss://api.ssi.com.vn/ws/v3/trading`; `"host:8443"` keeps the port; a
   * value that already starts with `wss://` is used as is (the path is appended only when the
   * value has none).
   */
  get tradingWsUrl(): string {
    let value = (this.tradingWsDomain || '').trim().replace(/\/+$/, '');
    if (!value.includes('://')) value = `wss://${value}`;
    const schemeEnd = value.indexOf('://') + 3;
    if (!value.slice(schemeEnd).includes('/')) value += TRADING_WS_PATH;
    return value;
  }

  /** A redacted description: secrets are never part of it. */
  toString(): string {
    return (
      `Config(clientId=${JSON.stringify(this.clientId)}, apiUrl=${this.apiUrl}, ` +
      `streamingUrl=${this.streamingUrl}, tradingApiDomain=${this.tradingApiDomain}, ` +
      `tradingWsDomain=${this.tradingWsDomain}, apiKey=${this.apiKey ? mask(this.apiKey) : "''"}, ` +
      `apiSecret=${this.apiSecret ? '***' : "''"}, privateKey=${this.privateKey ? '***' : "''"}, ` +
      `timeoutMs=${this.timeoutMs}, maxRetries=${this.maxRetries}, retryDelayMs=${this.retryDelayMs}, ` +
      `rateLimitPerSecond=${this.rateLimitPerSecond}, maxBatchOrders=${this.maxBatchOrders}, ` +
      `autoReconnect=${this.autoReconnect})`
    );
  }

  /** JSON.stringify(config) carries no secret. */
  toJSON(): Record<string, unknown> {
    return {
      clientId: this.clientId,
      apiUrl: this.apiUrl,
      streamingUrl: this.streamingUrl,
      tradingApiDomain: this.tradingApiDomain,
      tradingWsDomain: this.tradingWsDomain,
      apiKey: this.apiKey ? mask(this.apiKey) : '',
      apiSecret: this.apiSecret ? '***' : '',
      privateKey: this.privateKey ? '***' : '',
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      retryDelayMs: this.retryDelayMs,
      maxGetRetries: this.maxGetRetries,
      rateLimitPerSecond: this.rateLimitPerSecond,
      maxBatchOrders: this.maxBatchOrders,
      proxy: this.proxy ? '***' : undefined,
      userAgent: this.userAgent,
      acceptLanguage: this.acceptLanguage,
      autoReconnect: this.autoReconnect,
      otpPollIntervalMs: this.otpPollIntervalMs,
      otpPollMaxWaitMs: this.otpPollMaxWaitMs,
      logLevel: this.logLevel,
      downloadHosts: this.downloadHosts,
    };
  }

  [INSPECT_CUSTOM](): string {
    return this.toString();
  }
}
