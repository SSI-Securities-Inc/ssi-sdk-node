# AGENT.md - integration guide for `@ssi.developer/ssi-sdk` 3.4.2 (Node.js / TypeScript)

A self-contained guide for AI coding assistants and for people who integrate the SSI FastConnect v3 SDK for Node.js.
Everything below is taken from the 3.4.2 source code. When this file and the code disagree, the code wins; the type
declarations shipped in `dist/index.d.ts` are the final reference for signatures. Related files in the package:
`README.md` (usage), `API_METHODS.md` (method list), `CHANGELOG.md` (history).

Contents:
1. Installation
2. Configuration (`Config`, trading WebSocket options)
3. Authentication (OTP, Smart OTP, refresh, 401 / 403)
4. Public classes and methods, by service
5. Models (interfaces) and fields
6. Enums, constants, error classes and error codes
7. Streaming and trading WebSocket behaviour
8. Safety rules for generated integration code
9. TypeScript examples of the main flows
10. Upgrading from 3.3.2 and known limitations

Conventions used across the SDK:
- Every call that touches the network returns a `Promise`. There is no synchronous network API.
- Every duration the SDK defines is in **milliseconds** and its name ends in `Ms` (`timeoutMs`, `retryDelayMs`,
  `RateLimitError.retryAfterMs`). `Token.expiresAt` / `refreshExpiresAt` are epoch **seconds** (the server's value).
- Dates are text. Market data and order history take `YYYY/MM/DD`; creating an FCO (conditional order) takes
  `YYYY/MM/DD HH:MM:SS`. Wording below writes the same layout as `yyyy/MM/dd`.
- Money and prices in responses are JS `number` (IEEE-754 double). Requests take `PriceLike = number | string`.
  See section 8 for precision rules.

---

## 1. Installation

| Item | Value |
|---|---|
| npm package | `@ssi.developer/ssi-sdk` |
| Version | `3.4.2` (`import { VERSION } from '@ssi.developer/ssi-sdk'`) |
| Node.js | `>= 18.0.0` (`engines.node`) |
| Module formats | ESM (`dist/index.mjs`) and CommonJS (`dist/index.js`), one entry point `.`; types in `dist/index.d.ts` |
| Runtime dependencies | `axios` (REST), `ws` (WebSocket) |

```bash
npm install @ssi.developer/ssi-sdk@3.4.2
```

```typescript
// ESM / TypeScript
import { Auth, Data, Trading, Stream, asyncTradingWs, OrderSide, OrderType } from '@ssi.developer/ssi-sdk';
```

```javascript
// CommonJS
const { Auth, Data, Trading, Stream } = require('@ssi.developer/ssi-sdk');
```

Everything public is exported from the package root; there are no sub-path imports.

Architecture (top to bottom):

```
Facades:   Auth            Data              Trading                          Stream           asyncTradingWs(auth)
              |               |                 |                                 |                  |
Services:  TokenManager   MarketDataService  TradingService, AccountService,  StreamingService  TradingWSService
                                             PortfolioService
              |               |                 |                                 |                  |
Transport: RestClient (one per Auth, shared by Data and Trading)             WebSocketClient   TradingWSClient
```

`Auth` owns the `Config`, the `RestClient` and the token. `Data`, `Trading` and `Stream` take an `Auth` and share them.
The trading WebSocket is a separate, explicit opt-in: `Trading` and `Stream` never open it.

---

## 2. Configuration

### 2.1 `Config` / `ConfigOptions`

`new Auth(options)` accepts a `Config` or a plain `ConfigOptions` object; `new Auth(config, overrides)` builds a changed copy and
never mutates the `Config` you passed. `new Config(options)` throws `ConfigurationError` on an unknown option name.
`Config` fields are `readonly`; `config.toOptions()` returns the options to derive a changed copy. `toString()`, `toJSON()` and
`util.inspect` of a `Config` never contain `apiSecret` or `privateKey` (the `apiKey` is masked).

| Option | Type | Default | Limits and notes |
|---|---|---|---|
| `clientId` | `string` | `''` | Client id sent by the portfolio calls (balance, positions, PPMMR). |
| `apiUrl` | `string` | `https://api.ssi.com.vn` | REST base for auth and market data. Blank or missing = default; trailing `/` removed. |
| `streamingUrl` | `string` | `wss://stream.ssi.com.vn/ws/v3` | Must be `wss://`; checked at `connect()` (`WebSocketError`). Blank = default. |
| `tradingApiDomain` | `string` | `https://api.ssi.com.vn` | REST base for trading / account / portfolio paths. While it is the default it follows `apiUrl`. A bare `host[:port]` gets `https://`; path dropped. A scheme other than http/https throws `ValidationError` when `config.tradingApiUrl` is read. |
| `tradingWsDomain` | `string` | gives `wss://api.ssi.com.vn/ws/v3/trading` | A bare `host[:port]` gets `wss://` and `/ws/v3/trading`; a URL without path gets the path. Read through `config.tradingWsUrl`. Must end up `wss://`. |
| `apiKey` | `string` | `''` | Required by `authenticate`, `refresh`, `requestOtp` (missing = `AuthenticationError` at that call, not at construction). |
| `apiSecret` | `string` | `''` | Same as `apiKey`. **Not checked when the `Config` is built**: a missing secret is only noticed at the first auth call. Fail fast yourself (section 8). |
| `privateKey` | `string` | `''` | Base64 of an XML RSA key in the .NET `RSAKeyValue` form (`<RSAKeyValue><Modulus>...</Modulus><D>...</D>...</RSAKeyValue>`). Needed for every signed call (orders, modify, cancel, batch, FCO place / cancel, signed trading WS commands). Malformed = `ValidationError` when signing. Missing = `ValidationError` on REST, but `WebSocketError` on a signed trading WebSocket command. In both cases nothing is sent. |
| `timeoutMs` | `number` | `60000` | REST request timeout and WebSocket connect timeout; also the default `requestTimeoutMs` of `asyncTradingWs`. Not range-checked. |
| `maxRetries` | `number` | `5` | Timeout retries of a GET (never more than `maxGetRetries`), and the number of attempts for the **first** stream connection. Not range-checked. |
| `retryDelayMs` | `number` | `2000` | Base back-off. One GET wait is capped at 5000 ms. Stream reconnect delay uses it too (capped at 60 s). |
| `maxGetRetries` | `number` | `3` | Retries of a REST **GET** after the first call on HTTP 502/503/504, connection errors and timeouts (so at most 4 calls). Integer `0..10`; `0` turns all GET retries off (timeouts too). `undefined` / `null` = default. Anything else throws `ValidationError` from the constructor (value not echoed). Waits: from 0.5 s with jitter, max 5 s each, 15 s in total; a valid `Retry-After` on 502/503/504 is honoured up to 10 s. |
| `rateLimitPerSecond` | `number` | `10` | Client-side token bucket; `0` = unlimited. Lowered automatically to the server's `X-RateLimit-Limit`; a `X-RateLimit-Remaining: 0` pauses 1 s. |
| `maxBatchOrders` | `number` | `20` | Most orders per batch call; larger batches are refused locally (`ValidationError`). A non-integer or a value `< 1` silently falls back to 20. The server code default is 50, set per environment; the production value is not confirmed. |
| `proxy` | `string` | none | `http://user:pass@host:port` style URL, used by the REST client only (the WebSocket clients do not use it). |
| `userAgent` | `string` | a fixed desktop-browser string | Sent as `User-Agent` on REST and the trading WebSocket, and inside order payloads. |
| `acceptLanguage` | `string` | not sent | Opt-in `Accept-Language` on REST only (never on a WebSocket). One tag: ASCII letters, digits and `-`, at most 35 characters (`vi`, `en`, `en-US`). `''` = not set. Anything else (spaces, CR/LF, `,`, `;`, `=`, `_`, `*`, non-ASCII, non-string) throws `ValidationError` from the constructor; never trimmed or fixed silently. The server looks for `vi` and otherwise answers in English. |
| `downloadHosts` | `string[]` | `[]` | Extra hosts an OHLC file download link may point to, each `host` or `host:port` (no scheme, path, userinfo or spaces; IPv6 in brackets), at most 16. Needed only when the download server is not the host of `apiUrl`. Empty: only the `apiUrl` host is accepted, and an IP literal never. Anything else throws `ValidationError` from the constructor (value not echoed). Config only, not a per-call option. |
| `autoReconnect` | `boolean` | `true` | Re-open the **stream** socket after a drop. The trading WebSocket never reconnects by itself. |
| `otpPollIntervalMs` | `number` | `5000` | Smart OTP approval poll interval. |
| `otpPollMaxWaitMs` | `number` | `60000` | Total Smart OTP polling time (polls = this / interval). |
| `logLevel` | `string` | `'INFO'` | `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` (any letter case). `DEBUG` also prints one masked request line and one masked response line per REST call (section 2.3). DEBUG logs contain business data such as order contents and balances even though secrets are masked; do not enable DEBUG in production, and treat DEBUG logs as sensitive. |

Derived getters: `config.tradingApiUrl` (string, may throw `ValidationError`), `config.tradingWsUrl` (string).

### 2.2 Trading WebSocket options (`TradingWSClientOptions`, second argument of `asyncTradingWs`)

| Option | Type | Default | Notes |
|---|---|---|---|
| `requestTimeoutMs` | `number` | `Config.timeoutMs` (60000) through `asyncTradingWs`; 10000 when `TradingWSClient` is built directly | How long a command waits for its reply. A timed-out command is **not** retried. |
| `signatureEncoding` | `'auto' \| 'hex' \| 'base64'` | `'auto'` | `auto` = **hex** (the form the server verifies), fixed for the life of the client. `base64` only if you set it explicitly. The value is not checked at construction: an unknown value currently fails with `ValidationError` from the signer at the first signed command (nothing is sent). In every mode a refused signature (401006 / 401008 / 401013) fails the call at once and the command is **never re-sent**. |
| `handshakeGraceMs` | `number` | `500` | Time to wait after the upgrade for a refusal frame (`{code, msg}`). |
| `respectRateLimit` | `boolean` | `true` | Wait when the server says the command quota is used up. |
| `maxRateLimitWaitMs` | `number` | `2000` | Longest such wait. |
| `pingIntervalMs` | `number \| null` | `30000` | Keep-alive ping; `null` or `0` disables. |
| `userAgent` | `string` | `Config.userAgent` | |
| `connectFn`, `clock`, `sleepFn` | functions | built-in | Test seams; leave them out in applications. |

### 2.3 DEBUG log of REST requests and responses

**Warning: DEBUG logs contain business data such as order contents and balances even though secrets are masked; do not enable DEBUG in production, and treat DEBUG logs as sensitive.**

- **Turn on**: `logLevel: 'debug'` in `Config` (the value is compared in upper case, so `'DEBUG'` works too). At any other level
  (the default is `INFO`) these lines are not built at all: nothing extra is printed and no masking work is done. REST only; the
  WebSockets do not print them. Lines go through the SDK logger (stderr), for example `[DEBUG] ssi_sdk.transport.rest: --> GET ...`.
- **Format**: one request line before the call and one response line after it, each on a single line (control characters become spaces):
  ```
  --> [tags]METHOD /path query="a=b&c=d" headers={...} body=... size=N [try=k]
  <-- [tags]METHOD /path status=200 ms=N size=N headers={...} body=... [try=k]
  <-- [tags]METHOD /path error=ClassName ms=N [try=k]
  ```
  `query=-` / `body=-` mean none. The path has no query (the query is its own field). Header names are sorted. `size` is the size in bytes of the original body, before masking
  (not of the text shown). It is `0` when there is no body, and for a request body that fails closed (`[redacted: unable to log body]`); for a
  response body that fails closed it is still the real size. When the request fails with no response, only the error class name is shown (no message, no URL). `try=k` appears from the
  second HTTP request made for the same call (a GET retry, or a repeated download try).
  Fake example (values are made up):
  ```
  --> GET /api/v3/data/masterdata query="symbol=VN30F1M&n=2" headers={"Accept":"application/json","Authorization":"Bearer [redacted]","Content-Type":"application/json","User-Agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"} body=- size=0
  <-- GET /api/v3/data/masterdata status=200 ms=41 size=57 headers={"connection":"keep-alive","content-length":"57","content-type":"application/json","date":"Tue, 06 Jan 2026 03:00:00 GMT","keep-alive":"[redacted]","x-request-id":"req-12345"} body={"code":200,"data":[{"symbol":"VN30F1M","price":1234.5}]}
  --> POST /api/v3/trading/order query=- headers={"Accept":"application/json","Authorization":"Bearer [redacted]","Content-Type":"application/json","User-Agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36","X-Custom":"[redacted]"} body={"account":"***789","code":"[redacted]","symbol":"VN30F1M","side":"B","price":1250.5,"qty":2} size=92
  ```
  A request or trace id from the server (`x-request-id`, `x-correlation-id`, `x-trace-id`, `traceparent`) is shown when it is a plain
  id (letters, digits, `.`, `_`, `:`, `-`, up to 128 characters); otherwise it is `[redacted]`.
- **OHLC file download** (several requests per call): every request gets its own pair of lines with tags `[seg i/N]` (listing request
  `i` of `N`) and, once files are being downloaded, `[file k/M]` (file `k` of the `M` files of that listing), and `try=k` from the second try:
  ```
  --> [seg 2/5] GET /api/v3/data/file query="symbol=VN30F1M&timeFrame=1m&fromDate=2025/01/01&toDate=2025/01/31" headers={...} body=- size=0
  <-- [seg 2/5] GET /api/v3/data/file status=200 ms=41 size=122 headers={...} body={"code":200,"files":[{"date":"2025-01-02","dataLink":"[redacted]"}]}
  --> [seg 2/5][file 1/3] GET /api/v3/data/download
  <-- [seg 2/5][file 1/3] GET /api/v3/data/download status=200 ms=830 size=1048576
  ```
  The listing step (`GET data/file`) is shown in full but masked; `dataLink` is always `[redacted]`. The download step shows metadata only:
  method, fixed path, `status` or `error=`, `ms`, bytes received; never the query, headers, body, link or file name. A request for a
  fresh link of one file carries that file's `[seg][file]` tags and `try=`.
- **What is masked** (the marker is always `[redacted]`):
  - Headers: only an allowlist shows its value (`content-type`, `content-length`, `accept`, `accept-language`, `user-agent`,
    `retry-after`, `date`, `connection`, `transfer-encoding`, `content-encoding`, `cache-control`, `x-ratelimit-limit`,
    `x-ratelimit-remaining`; each cut at 256 characters and masked as text). Any other header shows its name only. `Authorization` is
    `Bearer [redacted]` (or `[redacted]` for another scheme).
  - Whole value hidden, by key name (header, query, JSON key, `name=value` in text; case-insensitive, punctuation ignored, and a key
    that merely CONTAINS one of these words counts): password, secret, token, key (so `apiKey`, `privateKey`), signature, otp, pin,
    session, authorization, cookie, `dataLink`, `transactionId`, customer identity (`idNumber`, `identity`, `idCard`, `passport`,
    `cccd`, `cmnd`), `clientId`, `deviceId`, `username`, `accountName`. This can hide a harmless key such as `mapping` (it contains `pin`).
  - Account numbers (`account`, `accountNo`, `accountNumber`, `accountId`, `acctNo`, their plural forms, any key containing
    `custody`, and the segment after `/account/` in a path): only the last 3 characters stay, as `***789`; 3 characters or fewer are
    fully hidden. An account number seen in the request is also removed from the response text.
  - Bodies of `/api/v3/auth/` calls (login, refresh, OTP), request and response: `[redacted: auth body]`.
  - `code` is hidden only in the request body of a `/api/v3/trading/` call (it is the OTP there); in a response `code` is a status code and is shown.
  - Free text: `Bearer <value>` and `Basic <value>`, `Authorization: <scheme> <credentials>`, `name=value` and `"name":"value"` for a
    sensitive name, the query and userinfo of a URL, JWT-shaped strings, and the client's own access token, `apiSecret`, `apiKey` and
    `privateKey` wherever they appear (also URL-encoded). Escapes (`%XX`, `+`, `\uXXXX`) are decoded up to 3 layers before checking.
  - Business data is NOT masked: prices, quantities, symbols, order ids, balances, order contents.
- **Fail closed**: if masking a field fails, or takes more than 250 ms for a line, or JSON is nested deeper than 64 levels, that field is
  shown as `[redacted: unable to log body]` (or `... headers]` / `... query]`; a path as `[redacted]`), never as raw text. A body that is
  meant to be JSON (JSON content type, or text starting with `{` or `[`) but does not parse is also hidden when its letters and digits
  (also after decoding) contain any word of the hidden-key list, when it is a `/api/v3/trading/` request and contains `code`, or when it mentions an
  account (`account`, `custody`) and no number could be masked. Other broken JSON is shown masked as text. So a `text/plain` body such as
  `[INFO] token=abc` is hidden whole, while `INFO token=abc ok` is shown as `INFO token=[redacted] ok`. An error inside the logging code never reaches your call.
- **Size**: each of `query`, `headers` and `body` is cut to 4096 bytes AFTER masking, followed by `[truncated N bytes]` (N = bytes left
  out). A body above 4 MiB is not scanned: `[body skipped: N bytes]`. A binary body is `[binary N bytes]`, a stream `[stream]`.
- **Known limits** (the masking is a safety net, not a guarantee):
  - JSON nested inside strings through many escape layers (from about 6 layers) can show a value in the query or the path.
  - A key written with a double escape (for example `\\u0074oken`) is not recognised as `token` in a body.
  - Broken JSON syntax in the query, path or a header (for example `{"token";"V"}`) can show the value; in a body it is hidden.
  - `Bearer` or `Basic` followed by a word is masked even in plain prose: `the Bearer of good news` is shown as
    `the Bearer [redacted] good news`, and `Basic usage of the SDK` as `Basic [redacted] of the SDK` (too much masked, never too little).
  - A `text/plain` body that starts with `[` or `{` and holds a sensitive word is hidden whole (see Fail closed).
  - `Token <v>`, `ApiKey <v>` and `Digest <v>` standing alone in free text (a space, no `:` or `=`) are not masked: `Token V` is shown as
    `Token V`. Only `Bearer` / `Basic`, `Authorization: <scheme> ...` and the `name=value` / `name: value` forms of a sensitive name are recognised.
  - A URL echoed inside text keeps its scheme, host and path; only its query and userinfo are removed (`https://api.example.test/v3/x/y?token=V`
    is shown as `https://api.example.test/v3/x/y?[redacted]`).

---

## 3. Authentication

### 3.1 Flows

| Need | Call |
|---|---|
| Market data only | `await auth.authenticate()` (no OTP: the SDK leaves the `otp` field out; the server accepts this for market-data access). |
| SMS / e-mail OTP | `await auth.requestOtp()` (or `requestOtpTyped()`), then `await auth.authenticate(otp)` or `await auth.ensureAuthenticated(otp)`. |
| Smart OTP (push approval) | `const { transactionId } = await auth.requestOtpTyped()`, then `await auth.ensureAuthenticated(undefined, transactionId)`: polls every `otpPollIntervalMs` until the user approves, for up to `otpPollMaxWaitMs`. If polling runs out while the transaction is still valid, call again with the same `transactionId`. |
| Renew | `await auth.refresh()` (explicit) or `await auth.ensureAuthenticated()` (reuse, refresh or fail). |
| Restore a cached token | `auth.setToken(token)` with a `Token` or `TokenInit`; persist with `token.toDict()` (raw values: store them encrypted). |

`otp` and `transactionId` are mutually exclusive (passing both throws `AuthenticationError`). `authenticate(undefined, transactionId)` is a single attempt and throws
`SmartOTPPendingError` while the approval is pending; `ensureAuthenticated` is the polling variant.

`ensureAuthenticated(otp?, transactionId?, pollIntervalMs?, pollMaxRetries?): Promise<string>` returns the access token:
1. current token still valid (30 s skew applied) -> returned as is;
2. token present and refreshable -> refresh (concurrent callers share one refresh request);
3. else `otp` -> authenticate; else `transactionId` -> Smart OTP polling;
4. else, with an expired token -> `ReauthenticationRequired`; with no token at all -> `AuthenticationError`.

Refresh rules:
- `refresh()` without a refresh token throws `AuthenticationError`; with an expired refresh token it throws
  `ReauthenticationRequired` before sending anything.
- A refresh refused with 401101-401104 or 401106-401108 throws `ReauthenticationRequired`, clears the stored token and
  stops sending it: ask the user for a new OTP.
- The server keeps one active session per `apiKey`, and reusing a refresh token revokes the whole session. A login or refresh
  in another process invalidates this process's token. Do not share one `apiKey` between processes that refresh independently.

### 3.2 HTTP 401 / 403 on REST

- REST never refreshes on its own: a 401 from any REST call throws `AuthenticationError` and the call is **not** replayed
  (orders included). Call `await auth.ensureAuthenticated()` before a batch of calls, or catch `AuthenticationError`,
  renew, and re-issue only **read** calls yourself.
- HTTP 403 throws `ForbiddenError`. `ForbiddenError extends AuthenticationError`, so an existing
  `catch (e) { if (e instanceof AuthenticationError) ... }` still catches it. Test `instanceof ForbiddenError` **first**
  (or `e.statusCode === 403`) to tell "not allowed" (for example a missing scope; renewing will not help) from "not
  authenticated". The message never names the scope or the token.
- Smart OTP: HTTP 202 / code 401114 = `SmartOTPPendingError`; 401113 / 401115 / 401116 = `SmartOTPRejectedError`
  (rejected, unknown or foreign transaction: start over with a new `requestOtp`).
- `AuthenticationError` and `APIError` are siblings under `SSIError`: `instanceof APIError` does not catch auth failures.

### 3.3 `Auth` members

| Member | Returns | Notes |
|---|---|---|
| `new Auth(options: ConfigOptions \| Config, overrides?: ConfigOptions)` | `Auth` | Throws `ConfigurationError` / `ValidationError` from `Config`. |
| `requestOtp()` | `Promise<Record<string, unknown>>` | Raw body. |
| `requestOtpTyped()` | `Promise<OTPResponse>` | `transactionId` set only for Smart OTP accounts. |
| `authenticate(otp?, transactionId?)` | `Promise<Token>` | |
| `refresh()` | `Promise<Token>` | |
| `ensureAuthenticated(otp?, transactionId?, pollIntervalMs?, pollMaxRetries?)` | `Promise<string>` | Access token. Defaults: `Config.otpPollIntervalMs`, `otpPollMaxWaitMs / interval`. |
| `token` / `getToken()` | `Token \| null` | |
| `accessToken` | `string \| null` | Never log it. |
| `isTokenExpired` | `boolean` | Missing, expired, within 30 s of expiry, or unknown expiry (`expiresAt <= 0`). |
| `hasRefreshToken` / `canRefresh` | `boolean` | `canRefresh`: refresh token present and not expired (unknown expiry is given the benefit of the doubt). |
| `setToken(token: Token \| TokenInit)` | `void` | Also sets the REST `Authorization` header. |
| `config`, `restClient`, `tokenManager` | readonly | `restClient` is advanced use (section 4.8). |

`Token` (class): `accessToken`, `tokenType`, `expiresAt` (s), `refreshToken`, `refreshExpiresAt` (s), getters
`effectiveExpiresAt` (earlier known expiry, 0 if none) and `canRefresh`; `Token.fromDict(data)`, `toDict()` (raw values).
`toString()`, `toJSON()` and `console.log` hide the secrets; only `toDict()` exposes them.

---

## 4. Public classes and methods

Notation: `?` = optional. "Throws" lists the errors specific to the method; every network call can also throw
`AuthenticationError` / `ForbiddenError` (401 / 403), `RateLimitError` (429), `APIError` (other HTTP error or a body with an
error code), `SSIError` with code `NETWORK_ERROR` / an errno / `ERR_CANCELED` (transport). Input checks throw `ValidationError`
before anything is sent.

### 4.1 Facades

| Class | Constructor | Members |
|---|---|---|
| `Auth` | `new Auth(options, overrides?)` | see 3.3 |
| `Data` | `new Data(auth)` | `marketData: MarketDataService` |
| `Trading` | `new Trading(auth)` | `trading: TradingService`, `account: AccountService`, `portfolio: PortfolioService`, `tokenManager` |
| `Stream` | `new Stream(auth)` | `streaming: StreamingService`, `tokenManager`, `updateToken(token: string): void`, `disconnect(): Promise<void>` |
| `asyncTradingWs` (alias `tradingWs`) | `asyncTradingWs(auth, options?: TradingWSClientOptions): Promise<TradingWSService>` | Connects to `config.tradingWsUrl` with `auth.ensureAuthenticated()` as token source. Throws `WebSocketError` when `config.tradingWsUrl` is not `wss://` (before connecting), `TradingWSError` when the server refuses the connection (401 / 403 / 429 / 500 frame). |

### 4.2 Market data: `data.marketData` (`MarketDataService`)

The Data API body is checked: a `code` other than 200 / 204 throws `APIError` even when `data` holds rows.
`symbol` is one ticker (`'SSI'`). `board` accepts `Board` or its string; `Board.DERIVATIVES` is not valid on these REST calls.

OHLC (`Historical` arguments = `(symbol, from, to, page = 1, size = 1000)`; `from` / `to` required, `YYYY/MM/DD` with
optional ` HH:MM:SS`):

| Method | Returns | Notes |
|---|---|---|
| `getOhlc1Minute(symbol)`, `getOhlc3Minute`, `getOhlc5Minute`, `getOhlc15Minute`, `getOhlc1Hour` | `Promise<OHLCData[]>` | Today. One page. |
| `getOhlc1MinuteHistorical(...Historical)`, `getOhlc3MinuteHistorical`, `getOhlc5MinuteHistorical`, `getOhlc15MinuteHistorical`, `getOhlc1HourHistorical`, `getOhlc1DayHistorical` | `Promise<OHLCData[]>` | One page (`page`, `size`). |
| `getOhlc1WeekHistorical`, `getOhlc1MonthHistorical` | `Promise<OHLCData[]>` (always rejects) | `@deprecated`: always throw `ValidationError` (server error 400210). Fetch 1-day bars and aggregate. |
| `iterOhlc(symbol, timeframe, from?, to?, size?)` | `AsyncGenerator<OHLCData>` | All pages; stops at the first empty or short page; newest first. `from` / `to` default to the start / end of today. `timeframe`: `Timeframe` or `'1m' \| '3m' \| '5m' \| '15m' \| '1h' \| '1d'`. |
| `getOhlcAll(symbol, timeframe, from?, to?, size?, ascending = false)` | `Promise<OHLCData[]>` | All pages in one array. |
| `downloadOhlcByDate(symbol, timeframe, date, destDir, options?)` | `Promise<OhlcFile[]>` | Save the Parquet file(s) covering one day. Node only. |
| `downloadOhlcByRange(symbol, timeframe, fromDate, toDate, destDir, options?)` | `Promise<OhlcFile[]>` | Same, for a date range. |
| `downloadOhlcByYear(symbol, timeframe, year, destDir, options?)` | `Promise<OhlcFile[]>` | Same, for a calendar year. |
| `downloadOhlcDailyHistory(symbol, destDir, options?)` | `Promise<OhlcFile[]>` | Save the single 1d file with the whole history. |

OHLC file download (Node only; uses `node:fs`; the SDK does not read Parquet). `timeframe` is `1m` or `15m` (a `Timeframe` member or the
string); `1d` only through `downloadOhlcDailyHistory`. Dates are real `YYYY/MM/DD`; `date` / `toDate` after today (Vietnam time) and a
future `year` are refused (`ValidationError`); the current year stops at today. `destDir` must be a non-empty string; an empty or whitespace-only value is refused (`ValidationError`). It is created if missing.

- `options` (`OhlcDownloadOptions`, all optional, unknown key = `ValidationError`): `overwrite` (default `false`), `signal`
  (`AbortSignal`), `maxFileBytes` (integer >= 1, default 2 GiB), `maxRequests` (integer >= 1, default 60), `fileTimeoutMs`
  (integer >= 1, default 30 min, total time per file including retries).
- `OhlcFile`: `{ path, symbol, timeframe, periodStart, periodEnd, sizeBytes, alreadyExisted }`. `periodStart` / `periodEnd` are
  `YYYY-MM-DD` strings (first and last day the file covers) or `null` for 1d. No link or token inside.
- The SDK asks for the link and downloads. Files are returned whole: a week (1m), a month (15m) or the whole history (1d), so rows
  outside your range may be inside: filter them yourself. No data gives `[]`. Oldest file first.
- An existing file is kept by default (`alreadyExisted: true`), even for the current period, so its data can be old: use
  `overwrite: true` to refresh. Files go one by one; the first error stops the call with no partial result, finished files stay,
  and calling again with `overwrite: false` continues. A `.part` temp file may remain if the process is killed. Files are written with mode `0o600` (Unix only).
- Links carry a token: never log or store one. The SDK never does, never follows a redirect, and sends the access token only to the
  `apiUrl` host or a `Config.downloadHosts` entry (an IP literal only when listed).
- Errors: `ValidationError` for input, options and the destination; `APIError` / `SSIError` for server, network, size, redirect, TLS
  (not retried), deadline (`fileTimeoutMs` used up: final) and `ERR_CANCELED` for `signal`. Writing the local file can fail with `SSIError`
  code `FILE_WRITE_FAILED` (write, disk full or move into place) and `DEST_OUTSIDE` (the target path would leave `destDir`); these are
  not `ValidationError`. HTTP 401 at the download step (no access token, or the token refused) is `AuthenticationError` and is not
  retried. Server `403214` (one retry with a fresh link),
  `429212` (waits, same link, 3 tries in all), `503207` (fresh link, 3 tries in all), `404214` (no retry).
- What an error from the download feature may show: the server's text is cleaned before it goes into an error, in both steps (listing
  `GET data/file` and file download). The message, `responseBody` and `cause` carry no `Bearer <value>`, no `token=<value>` and no link
  that the server echoed back (a link becomes `[url]`, the current access token and the download token become `[redacted]`); the listing
  step drops `cause`. The download step keeps no body and only a `retry-after` header (whole seconds, else dropped). Exception: the
  `error.headers` of a listing-step (`GET data/file`) error still hold the server's response headers as received, and only the
  same patterns inside the values are cleaned (a value with a `Bearer ` or `token=` prefix is masked; a bare value in a header, such as a
  `set-cookie` or an echoed token with no prefix, is not). Do not log or forward `error.headers` of that step.

Indexes, securities, master data, corporate actions:

| Method | Returns | Notes |
|---|---|---|
| `getIndexes()` / `getIndexesByBoard(board)` | `Promise<MarketIndexes[]>` | |
| `getIndexSummary(index)` / `getBoardSummary(board)` | `Promise<MarketIndexSummary \| undefined>` | |
| `getIndexSummaryHistorical(index, tradingDate)` / `getBoardSummaryHistorical(board, tradingDate)` | `Promise<MarketIndexSummary \| undefined>` | `tradingDate` must be a real date `yyyy/MM/dd`, else `ValidationError` before any request. The message quotes at most the first 32 UTF-16 code units of your value (`...` when longer), non-printable-ASCII units shown as `?`; a non-string is named only by its type. |
| `getSecuritiesInfo(symbol)` | `Promise<SecuritiesInfo \| undefined>` | |
| `getSecuritiesInfoByIndex(index)` / `getSecuritiesInfoByBoard(board)` | `Promise<SecuritiesInfo[]>` | |
| `getSecuritiesSummary(symbol)` / `getSecuritiesSummaryByIndex(index)` | `Promise<SecuritiesSummary[]>` | Today; follows `pagesCount` (all pages). |
| `getSecuritiesSummaryHistorical(symbol, from, to)` / `getSecuritiesSummaryByIndexHistorical(index, from, to)` | `Promise<SecuritiesSummary[]>` | All pages. |
| `getMasterData()` / `getMasterDataHistorical(from, to)` | `Promise<MasterData[]>` | Ceiling / floor / reference price; all pages. |
| `getCorporateActions(symbol?, language = 'vn')` | `Promise<CorporateAction[]>` | `language`: `'vn'` or `'en'`. All pages. |
| `getCorporateActionsHistorical(from, to, symbol?, language = 'vn')` | `Promise<CorporateAction[]>` | At most 5 days per request (`from` to `to`). |

### 4.3 Accounts: `trading.account` (`AccountService`)

| Method | Returns |
|---|---|
| `getAccountInfo()` | `Promise<Account[]>` |

### 4.4 Portfolio: `trading.portfolio` (`PortfolioService`)

`accountNo` is required everywhere (`ValidationError` when empty). Options are always the last argument.
`PositionQueryOptions = { querySummary?: boolean }` (default `true`); `OrderBookQueryOptions = { symbol?: string; orderStatus?: string }`
(sent only when not blank; a non-boolean / non-string throws `ValidationError`).

| Method | Returns | Notes |
|---|---|---|
| `getEquityBalance(accountNo)` | `Promise<EquityAccountBalance \| undefined>` | `undefined` when no equity section. |
| `getDerivativeBalance(accountNo)` | `Promise<DerivativeAccountBalance \| undefined>` | |
| `getEquityPositions(accountNo, options?)` | `Promise<EquityPosition[] \| undefined>` | |
| `getDerivativePositions(accountNo, options?)` | `Promise<AllDerivativePosition \| undefined>` | Open and closed. |
| `getOpenDerivativePositions(accountNo, options?)` / `getClosedDerivativePositions(accountNo, options?)` | `Promise<DerivativePosition[]>` | Empty when no derivative section. |
| `getEquityPpmmr(accountNo)` | `Promise<EquityPPMMR \| undefined>` | Purchasing power and margin ratios. |
| `getDerivativePpmmr(accountNo)` | `Promise<DerivativePPMMR \| undefined>` | |
| `getTodayOrders(accountNo, options?)` | `Promise<Order[]>` | One request, page size 1000. |
| `getHistoricalOrders(accountNo, fromDate, toDate, options?)` | `Promise<Order[]>` | Dates `YYYY/MM/DD`, both required. One request, page size 1000. |

### 4.5 Orders: `trading.trading` (`TradingService`)

All order calls are signed (`privateKey`), sent **once** and never retried by the SDK. `clientRequestId` is your idempotency key
(at most 20 characters; generated when omitted). Reusing it the same day gives `DuplicateRequestError` (HTTP 409): the first
order may be live.

| Method | Returns | Notes |
|---|---|---|
| `placeOrder(accountNo, symbol, side: OrderSide, quantity: number, price: PriceLike \| null \| undefined, orderType: OrderType, clientRequestId?)` | `Promise<PlaceOrderResponse>` | `quantity`: integer > 0. `price` required for `LO` / `PLO`. `price` rejected when negative, NaN, infinite, a boolean, an exponent / separator string. **A price of `0` is accepted for any type**: check `> 0` yourself for priced orders. |
| `placeLimitOrder(accountNo, symbol, side, quantity, price: PriceLike, clientRequestId?)` | `Promise<PlaceOrderResponse>` | `LO`; `price` must be > 0. |
| `placeMarketOrder(accountNo, symbol, side, quantity, clientRequestId?)` | `Promise<PlaceOrderResponse>` | `MTL`. |
| `placeAtoOrder(...)` / `placeAtcOrder(...)` | `Promise<PlaceOrderResponse>` | Same arguments as `placeMarketOrder`. |
| `modifyOrderPrice(accountNo, clientRequestId, price)` / `modifyOrderPriceByOrderId(accountNo, orderId, price)` | `Promise<ModifyOrderResponse>` | `price` > 0. One call changes price **or** quantity. |
| `modifyOrderQuantity(accountNo, clientRequestId, quantity)` / `modifyOrderQuantityByOrderId(accountNo, orderId, quantity)` | `Promise<ModifyOrderResponse>` | |
| `modifyOrderPriceById`, `modifyOrderQuantityById` | same | `@deprecated` aliases of the `...ByOrderId` methods. |
| `cancelOrder(accountNo, clientRequestId)` / `cancelOrderById(accountNo, orderId)` | `Promise<CancelOrderResponse>` | |
| `placeBatchOrders(orders: readonly BatchPlaceOrderItem[])` | `Promise<BatchOrderResponse>` | 1..`maxBatchOrders` orders, all validated first; one signed request; the server accepts or rejects the batch as a whole. Throws `ValidationError` (empty, too many, bad item), `DuplicateRequestError`. |
| `cancelBatchOrders(orders: readonly BatchCancelOrderItem[])` | `Promise<BatchOrderResponse>` | Each item: `accountNo` and exactly one of `orderId` / `clientRequestId`. |
| `getMaxBuySell(accountNo, symbol, price)` | `Promise<MaxBuySellResponse>` | |
| `getMaxBuySellAtMarketPrice(accountNo, symbol)` | `Promise<MaxBuySellResponse>` | |

REST batch results: `results[].success` uses `Boolean(...)` (the text `"false"` reads as `true`); the trading WebSocket typed
batch is strict (section 4.7).

### 4.6 FCO conditional orders: `trading.trading`

Creating: `fromDate` / `toDate` are `YYYY/MM/DD HH:MM:SS`, `from <= to`, window at most 31 days (`fromBeginningOfDay()` /
`fromEndOfDay()` / `convertToDatetimeStr(date)` help). `code` is the optional OTP for conditional orders (omitted when empty).
Trigger fields (`stopPrice`, `activePrice`, `trailingAmount`, `tpActivePrice`, `slActivePrice`, slips) are `NumberLike` and go
out as JSON numbers; a decimal string a JS number cannot hold exactly is refused. Order prices (`price`, `tpPrice`, `slPrice`)
take a number, a decimal string or an `OrderType` word (`MP`, `MTL`, ...) for a market-priced leg (the slip is then ignored).
`operator` takes `FCOOperator` or its string (`'greater_or_equal'`, ...).

| Method | Returns |
|---|---|
| `placeFcoGtd(accountNo, symbol, side, quantity, price, priceSlip, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `placeFcoStop(accountNo, symbol, side, quantity, stopPrice, operator, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `placeFcoStopLimit(accountNo, symbol, side, quantity, price, priceSlip, stopPrice, operator, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `placeFcoTrailingStop(accountNo, symbol, side, quantity, activePrice, trailingAmount, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `placeFcoTrailingStopLimit(accountNo, symbol, side, quantity, activePrice, trailingAmount, priceSlip, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `placeFcoOco(accountNo, symbol, side, quantity, tpActivePrice, slActivePrice, tpPrice, slPrice, tpSlip, slSlip, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `placeFcoBullBear(accountNo, symbol, side, quantity, price, priceSlip, tpActivePrice, slActivePrice, tpPrice, slPrice, tpSlip, slSlip, fromDate, toDate, code?)` | `Promise<FCOPlaceResponse>` |
| `cancelFco(fcoId, code?)` | `Promise<FCOCancelResponse>` |

Queries (one page each; `pageIndex` / `pageSize` sent only when given, else the server default; `pagesCount` can miss the last
partial page, so page until a page comes back empty):

| Method | Returns | Notes |
|---|---|---|
| `getFcoByAccountNo(accountNo, pageIndex?, pageSize?)` | `Promise<FCOListResponse>` | Derivative accounts end in 8. |
| `getFcoBySymbol(accountNo, symbol, pageIndex?, pageSize?)` | `Promise<FCOListResponse>` | |
| `getFcoByStatus(accountNo, processStatus \| processStatus[], pageIndex?, pageSize?)` | `Promise<FCOListResponse>` | `FCOStatus` or its string; an array matches several. |
| `getFcoByDate(accountNo, fromDate, toDate, pageIndex?, pageSize?)` | `Promise<FCOListResponse>` | **Dates only** `YYYY/MM/DD`; a value with a time throws `ValidationError` (not cut silently); `''` / `null` rejected. |
| `getFcoById(accountNo, fcoId)` | `Promise<FCOInfo \| undefined>` | `undefined` when not found. |
| `getFcoOrderBook(fcoId, pageIndex?, pageSize?)` | `Promise<FCOOrderBookResponse>` | `undefined` / `null` paging = 1 / 10. |
| `getFcoStatusHistory(fcoId)` | `Promise<FCOStatusHistoryItem[]>` | Empty when none. |

### 4.7 Trading WebSocket: `TradingWSService` (from `await asyncTradingWs(auth, options?)`)

Order methods return the immediate ack (status `PD`); the outcome arrives as order events. Commands are sent once: never
retried, not on timeout and not on a refused signature. Generic replies are `TradingWSResponse`
(`{ id, method, status, result, rateLimit, receivedTime?, serverProcessingTime? }`; read `result`). An error frame throws
`TradingWSError`; no reply within `requestTimeoutMs` or a closed socket throws `WebSocketError`.

| Method | Returns | Notes |
|---|---|---|
| `client` | `TradingWSClient` | Set `ws.client.onEvent = (frame) => ...` to receive events (and late acks). |
| `close()` | `Promise<void>` | |
| `onClose` (get / set), `lastCloseInfo` | `((info: CloseInfo) => void) \| undefined`, `CloseInfo \| null` | Section 7.3. |
| `command(method, params)` | `Promise<TradingWSResponse>` | Raw command, first reply, no retry. |
| `placeOrder(accountNo, symbol, side, quantity, price, orderType, clientRequestId?)` | `Promise<PlaceOrderResponse>` | Same checks as REST `placeOrder` (0 accepted). |
| `amendOrder(accountNo, price?, quantity?, orderId?, clientRequestId?)` | `Promise<ModifyOrderResponse>` | Price **or** quantity; exactly one id. |
| `cancelOrder(accountNo, orderId?, clientRequestId?)` | `Promise<CancelOrderResponse>` | Exactly one id. |
| `placeBatchOrders(orders)` / `cancelBatchOrders(orders)` | `Promise<BatchOrderResponse>` | Typed. `results[].success` is `true` only for the JSON boolean `true` and only means "accepted" (`PD`); a missing / malformed `results` = `[]`. |
| `batchNewOrders(orders)` / `batchCancelOrders(orders)` | `Promise<TradingWSResponse>` | Same commands, raw reply. |
| `placeFco(order: FcoParamsKind)` | `Promise<FCOPlaceResponse>` | `{ kind: 'gtd' \| 'stop' \| 'trailingStop' \| 'oco' \| 'bullBear', params }` with the REST param interfaces. |
| `cancelFco(fcoId, code?)` | `Promise<FCOCancelResponse>` | |
| `listFco(accountNo, options?: FcoListOptions)` | `Promise<TradingWSResponse>` | Options: `fcoId`, `type`, `processStatus`, `symbol`, `side`, `fromDate`, `toDate` (dates only `YYYY/MM/DD`; a time = `ValidationError`, nothing sent), `pageIndex`, `pageSize`. |
| `fcoOrderBook(fcoId, pageIndex?, pageSize?)` | `Promise<TradingWSResponse>` | `undefined` or `null` = defaults 1 and 10; any other value must be an integer >= 1 (`ValidationError`, nothing sent). No upper bound. |
| `fcoStatusHistory(fcoId)` | `Promise<TradingWSResponse>` | |
| `subscribeOrderEvents(accountNo)` / `unsubscribeOrderEvents(accountNo)` | `Promise<void>` | Does not wait for the ack. |
| `subscribePortfolioEvents(accountNo)` / `unsubscribePortfolioEvents(accountNo)` | `Promise<void>` | |
| `subscribeOrderEventsWithAck(accountNo, options?: { timeoutMs? })` / `subscribePortfolioEventsWithAck(...)` | `Promise<SubscribeAckResult>` | Waits for the ack (section 7.4). |
| `unsubscribeAllEvents()` | `Promise<void>` | |
| `queryPosition(accountNo, querySummary = true)` | `Promise<TradingWSResponse>` | |
| `queryMaxBuySell(accountNo, symbol, price?)` | `Promise<TradingWSResponse>` | `price` omitted = server reference price. |
| `queryAccountBalance(accountNo)` / `queryPpmmrAccount(accountNo)` | `Promise<TradingWSResponse>` | |
| `queryOrderBook(accountNo, query?: OrderBookQuery)` | `Promise<TradingWSResponse>` | `query.fromDate` and `query.toDate` are **required** (`YYYY/MM/DD`, `from <= to`) although typed optional; missing / blank = `ValidationError`, nothing sent. `symbol`, `orderStatus`, `pageIndex`, `pageSize` optional. |

`TradingWSClient` (advanced): `connect()`, `close()`, `isConnected`, `lastCloseInfo`, `rejection`, `onEvent`, `onClose`,
`rateLimit`, `request(method, params)`, `requestStream`, `nextResponse`, `forget`, `subscribe(channel, topics)`,
`subscribeWithAck(channel, topics, options?)`, `unsubscribe(channel, topics)`, `ping()`.

### 4.8 Streaming: `stream.streaming` (`StreamingService`)

Every method below returns a `Promise`: `await` it. Call `connect()` first. `symbols` / `indices` are arrays of codes.
`onResponse?: (response: Record<string, unknown>) => void` receives the server's reply to that request.

| Method | Returns | Notes |
|---|---|---|
| `connect()` | `Promise<void>` | Resolves when the first socket is up. Throws `WebSocketError` (not `wss://`, or first connection failed after `maxRetries` attempts), `AuthenticationError` / `ForbiddenError` (credentials refused twice, or cannot be renewed without OTP). |
| `disconnect()` | `Promise<void>` | Stops reconnecting, closes, forgets subscriptions. |
| `wait(timeoutMs?)` | `Promise<void>` | Until the connection ends for good, or the timeout. |
| `ping(onResponse?, intervalMs?)` | `Promise<void>` | With `intervalMs`, pings in the background (a new call replaces the loop). |
| `listSubscription(timeoutMs = 5000)` | `Promise<{ trading: string[]; data: string[] }>` | Throws `WebSocketError` when not connected or no reply. |
| `unsubscribeAll()` | `Promise<{ trading: string[]; data: string[] }>` | Removes everything the server reports; returns the topics removed. |
| `subscribeSymbolTrade(symbols, onResponse?)` / `unsubscribeSymbolTrade(symbols)` | `Promise<void>` | Alias `subscribeTrades` / `unsubscribeTrades`. |
| `subscribeSymbolQuote` / `unsubscribeSymbolQuote` | `Promise<void>` | Alias `subscribeQuotes` / `unsubscribeQuotes`. |
| `subscribeSymbolRoom` / `unsubscribeSymbolRoom` | `Promise<void>` | Foreign room. Alias `subscribeForeignRoom` / `unsubscribeForeignRoom`. |
| `subscribeSymbolPutThrough` / `unsubscribeSymbolPutThrough` | `Promise<void>` | Alias `subscribePutThrough` / `unsubscribePutThrough`. |
| `subscribeSymbolOddLot` / `unsubscribeSymbolOddLot` | `Promise<void>` | Alias `subscribeOddLot` / `unsubscribeOddLot`. |
| `subscribeSymbolOhlcv(symbols, interval, onResponse?)` / `unsubscribeSymbolOhlcv(symbols, interval)` | `Promise<void>` | `interval`: `'tick' \| '1m' \| '5m'` (or `Timeframe.MINUTE_1 / MINUTE_5`); others rejected. Alias `subscribeCandles` / `unsubscribeCandles`. |
| `subscribeSymbol(symbols, onResponse?)` / `unsubscribeSymbol(symbols)` | `Promise<void>` | Trade + quote + room. |
| `subscribeBoard(boards: Board[], onResponse?)` / `unsubscribeBoard(boards)` | `Promise<void>` | Whole exchange (`trade.HOSE@*`). Alias `subscribeExchangeTrades` / `unsubscribeExchangeTrades`. |
| `subscribeIndex(indices, onResponse?)` / `unsubscribeIndex(indices)` | `Promise<void>` | Constituents of an index (`trade.VN30@*`). Alias `subscribeIndexConstituents` / `unsubscribeIndexConstituents`. |
| `subscribeIndexTrade(indices, interval?, onResponse?)` / `unsubscribeIndexTrade(indices, interval?)` | `Promise<void>` | Ticks of the index itself (`trade.index.<code>`); `1m` / `5m` for candles. `UPCOMINDEX` is sent as `HNXUPCOMINDEX`. Alias `subscribeIndexTicks` / `unsubscribeIndexTicks`. |
| `subscribeIndexSummary(indices, onResponse?)` / `unsubscribeIndexSummary(indices)` | `Promise<void>` | `IndexSummaryMessage`. |
| `subscribeMarketFlag(onResponse?)` / `unsubscribeMarketFlag()` | `Promise<void>` | Session flags. Alias `subscribeSessionFlag` / `unsubscribeSessionFlag`. |
| `subscribeMarket(symbols, onResponse?)` / `unsubscribeMarket(symbols)` | `Promise<void>` | Master data. Alias `subscribeMasterData` / `unsubscribeMasterData`. |
| `subscribeOrderStatus(accountNo = '*', onResponse?)` / `unsubscribeOrderStatus(accountNo = '*')` | `Promise<void>` | Order status, fills and FCO updates (`order.<account>`). Alias `subscribeOrders` / `unsubscribeOrders`. `subscribeFcoOrderStatus` is a `@deprecated` alias. |
| `subscribePortfolio(accountNo = '*', onResponse?)` / `unsubscribePortfolio(accountNo = '*')` | `Promise<void>` | Derivative position updates. Alias `subscribePositions` / `unsubscribePositions`. |

Callbacks (get / set properties; setting one subscribes nothing, it only chooses delivery; a callback may be async):

| Property | Receives |
|---|---|
| `onData` | every DATA message (`DataMessage`) |
| `onTrading` | every TRADING message (`TradingMessage`) |
| `onHeartbeat` | `HeartbeatMessage` |
| `onMarketFlag` | `MarketFlagMessage` |
| `onIndexSummary` | `IndexSummaryMessage` |
| `onOrder` | `OrderStatusMessage` (`orderEvent`) |
| `onOrderMatch` | `OrderMatchMessage` (`orderMatchEvent`) |
| `onPortfolio` | `PortfolioMessage` (`clientPortfolioEvent`) |
| `onConnection` | `ConnectionEvent { state: 'connected' \| 'reconnected' \| 'disconnected' \| 'failed', reconnectCount, error? }` |
| `onClose` | `CloseInfo` (section 7.3) |

State: `isConnected`, `lastError` (`Error \| null`), `reconnectCount`, `lastCloseInfo`.
FCO updates (`fcoEvent`, `StreamingType.FCO_ORDER`) have no typed callback: read them in `onTrading` (`FCOOrderUpdateMessage`).

Message helpers: `classifyDataMessage(msg) -> { kind: DataKind, message }`, `parseDataMessage(msg)`,
`classifyTradingMessage(msg) -> { kind: TradingKind, message }`, `parseTradingMessage(msg)`.
`DataKind`: `trade`, `indexTick`, `interval`, `quote`, `room`, `marketFlag`, `indexSummary`, `marketData`, `marketStatus`,
`put`, `oddLot`, `raw`. `TradingKind`: `order`, `orderMatch`, `portfolio`, `fco`, `raw`.

### 4.9 Utilities and advanced exports

| Export | Signature | Notes |
|---|---|---|
| `buildTopic` | `(topicType, filter?, interval?) => string` | Validated topic string; throws `ValidationError`. |
| `buildTopics` | `(topicType, filters: string[], interval?) => string[]` | One topic per filter; empty list = error. |
| `TOPIC_TYPES`, `STREAM_INTERVALS`, `STREAM_INTERVAL_ALL` (`'*'`), type `StreamInterval` | constants | |
| `convertToDatetimeStr(date)` | `(Date \| string \| number) => string` | `YYYY/MM/DD HH:mm:ss`. |
| `todayDateStr()`, `fromBeginningOfDay()`, `fromEndOfDay()` | `() => string` | `YYYY/MM/DD`, `... 00:00:00`, `... 23:59:59` (local time of the process). |
| `generateRequestId()` | `() => string` | Random id usable as `clientRequestId`. |
| `toFloat`, `toInt`, `toNumber`, `toPrice` | converters | `toPrice` returns a number or the order-type word. |
| `redact(data)`, `mask(value)` | log helpers | `mask` keeps at most the last 4 characters (none for 8 or fewer). Use before logging anything from the SDK. |
| `sign(data, privateKey, encoding = 'hex')` | `string` | RSA PKCS#1 v1.5 SHA-256. Throws `ValidationError` on a missing / malformed key or an unknown encoding. |
| `RateLimiter` | class | Token bucket. |
| `TokenManager`, `AccountService`, `MarketDataService`, `TradingService`, `PortfolioService`, `StreamingService`, `TradingWSService` | classes | For direct use; normally reached through the facades. |
| `RestClient` | class | `request(method, path, options?: RequestOptions)` with `{ params?, data?, headers?, retry?, signal? }`, `get`, `post`, `put`, `delete`, `rateLimit`. Advanced; its second constructor argument is internal. `retry` defaults to `true` for GET only; never set `retry: true` on an order, cancel or other write. |
| `WebSocketClient`, `TradingWSClient`, `MUTATING_METHODS`, `buildCommand`, `unwrap`, `tradingEventFromFrame`, `TradingEvent` | transport | Advanced. |

Deprecated builder / mapper aliases still exported: `buildGtdPayload`, `buildStopPayload`, `buildTrailingStopPayload`,
`buildOcoPayload`, `buildBullBearPayload` (use `gtdToPayload`, ...), `mapFcoParams`, `mapFcoInfo`, `mapFcoListResponse`,
`mapFcoOrder`, `mapFcoOrderBookResponse`, `mapFcoPlaceResponse`, `mapFcoCancelResponse` (use `fcoParamsFromDict`, ...).

Also exported for advanced use (prefer the service methods):

- Parsers (server body -> model): every `...FromDict`, `...FromList` and `...FromResponse` function, for example
  `ohlcFromList`, `accountsFromList`, `placeOrderResponseFromDict`, `fcoStatusHistoryFromResponse`, and the stream message
  parsers `tradeMessageFromDict`, `quoteMessageFromDict`, `orderStatusMessageFromDict`, ...
- Builders (model -> query / body): every `...ToParams` and `...ToPayload` function, for example `ohlcRequestToParams`,
  `placeOrderToPayload`, `fcoCancelToPayload`; plus `requestMessageToDict` (`RequestMessage` -> the dict sent over the socket)
  and `fcoParamsToDict` (keeps only the set values; a legitimate 0 is kept).
- Helpers used by them: `toSeconds`, `toBoard`, `blankToUndefined`, `parseStatus`, `parseOperator`, `parseFcoCommon`,
  `placeOrderPriceText`, `priceAndSlip`, `legPriceText`.
- Request types (input of the builders): `TokenRequest`, `OTPRequest`, `RefreshTokenRequest`, `OHLCRequest`,
  `SecuritiesSummaryRequest`, `MasterDataRequest`, `CorporateActionsRequest`, `PlaceOrderRequest`, `ModifyOrderRequest`,
  `CancelOrderRequest`, `MaxBuySellRequest`, `BatchOrderRequest`, `AccountBalanceRequest`, `PositionsRequest`, `PPMMRRequest`,
  `OrderBookRequest`, `FCOCommon`, `FCOListRequest`, `FCOOrderBookRequest`, `FCOCancelRequest`, `FCOStatusHistoryRequest`.
- Stream / WebSocket types:

| Type | Shape |
|---|---|
| `DataCallback`, `TradingCallback`, `HeartbeatCallback` | `(message) => void \| Promise<void>`: one parsed data / trading / heartbeat message. |
| `ResponseCallback` | `(response: Record<string, unknown>) => void \| Promise<void>`: the server response as a plain dict. |
| `ConnectionCallback` | `(event: ConnectionEvent) => void \| Promise<void>`. |
| `ConnectionState` | `'connected' \| 'reconnected' \| 'disconnected' \| 'failed'` (the `state` of `ConnectionEvent`). |
| `MessageHandler` | `(message) => void \| Promise<void>`: handler of one decoded frame in `WebSocketClient`. |
| `TokenProvider` | `(forceRefresh: boolean) => string \| null \| undefined` (or a `Promise` of it); called before every connect. |
| `WebSocketClientOptions` | `tokenProvider?`, `expiryProvider?` (epoch second when the credentials stop working, 0 = unknown), `autoReconnect?` (default `config.autoReconnect`), `agent?` (HTTP(S) proxy agent); `connectFn?`, `sleepFn?`, `random?`, `clock?` are injection hooks. |
| `TradingEventKind` | `'order' \| 'portfolio' \| 'unknown'`: `kind` of a `TradingEvent`, from the topic prefix (`order.` / `portfolio.`, case-insensitive). |
| `SubscribeAckOptions` | `{ timeoutMs? }` for `subscribeWithAck`: wait for the ack, counted from the send; default `requestTimeoutMs` (10000); finite and > 0. |
| `SubscribeAckRejection` | `{ category: SubscribeRejectCategory, count: number \| null }`, items of `SubscribeAckResult.rejected`. |
| `SubscribeRejectCategory` | `'Invalid' \| 'Denied (scope)' \| 'Denied (account)' \| 'Rejected (subscription limit reached)'`. |
| `RequestMessage` | `{ method, channel, topics: string[] }`: one outbound message sent over the stream socket. |
| `MarketStatusMessage` | `{ market, status, tradingDate }` (strings; `tradingDate` as the server formats it). |

---

## 5. Models and fields

All models are plain interfaces built by the SDK (no classes except `Token`, `OTPResponse`, `TradingEvent`). An enum-typed
field holds the enum member when known and the **raw value** when the server sends something this SDK does not know, so
type it as `Enum | string` and keep a default branch.

### 5.1 Exact text companions (`...Raw`)

`OHLCData`, `MarketIndexSummary`, `SecuritiesSummary` and `SecuritiesInfo` carry `<field>Raw?: string`: the value exactly as the
Data API sent it (`""` when missing or null; a JSON number is converted to its text, and digits that `JSON.parse` already rounded
cannot be recovered). Use them (or a decimal library) when decimals matter. OHLC `volume` is cut to an integer: use `volumeRaw`.

- `OHLCData`: `symbol`, `tradingDate` (server text), `openPrice`, `highPrice`, `lowPrice`, `closePrice`, `volume`, `value`
  (numbers); `openPriceRaw`, `highPriceRaw`, `lowPriceRaw`, `closePriceRaw`, `volumeRaw`, `valueRaw`.
- `MarketIndexes`: `index`, `indexName`, `board?` (`Board \| string`), `boardRaw?`.
- `MarketIndexSummary`: `tradingDate`, `totalTrade`, `totalTradeValue`, `totalMatch`, `totalMatchValue`, `totalDeal`,
  `totalDealValue`, `indexChange`, `indexChangePercent`, `indexValue`, `totalAdvanceStock`, `totalDeclineStock`,
  `totalSteadyStock`, `totalCeilingStock`, `totalFloorStock`, `totalPropBuy`, `totalPropBuyValue`, `totalPropSell`,
  `totalPropSellValue`, optional foreign fields `totalBuyForeign`, `totalBuyForeignValue`, `totalSellForeign`,
  `totalSellForeignValue`, `netPurchasesForeignVolume`, `netPurchasesForeignValue`; `...Raw` for the value / change / foreign fields.
- `SecuritiesInfo`: `symbol`, `board?`, `symbolNameVi?`, `symbolNameEn?`, `lotSize?`, `maturityDate?`, `firstTradingDate?`,
  `lastTradingDate?`, `cwUnderlyingSymbol?`, `cwExercisePrice?`, `cwExecutionRatio?`, `listedShares?`, `icbCode?`, `icbName?`,
  `iIndex?`, `iNav?`, `openInterest?`, `settlementPrice?`, `stockType?`; `...Raw` for the cw / iIndex / iNav / openInterest /
  settlementPrice fields. A missing numeric field is `undefined`, not 0. `index` is `@deprecated` and always `undefined` (use `iIndex`).
- `SecuritiesSummary`: `symbol`, `tradingDate`, `priceChange`, `priceChangePercent`, `openPrice`, `highPrice`, `lowPrice`,
  `closePrice`, `averagePrice`, `totalMatch`, `totalMatchValue`, `totalBuy`, `totalTradeBuy`, `totalSell`, `totalTradeSell`,
  `totalForeignBuy`, `totalForeignBuyValue`, `totalForeignSell`, `totalForeignSellValue`, `remainForeignRoom`,
  `totalForeignRoom`, `totalDeal`, `totalDealValue`, `openInterest`, `settlementPrice`; `...Raw` companions.
  `ceiling` / `floor` / `refPrice` are `@deprecated` and always `undefined`: use `getMasterData()`.
- `MasterData`: `board?`, `symbol`, `tradingDate`, `ceiling`, `floor`, `refPrice`.
- `CorporateAction`: all strings: `symbol`, `eventTitle`, `exrightDate`, `recordDate`, `issueDate`, `exchange`, `ratio`
  (`""` when the server leaves it blank).

### 5.2 Accounts and portfolio

- `Account`: `accountNo`, `accountType?` (`AccountType \| string \| number`; raw when unknown).
- `EquityAccountBalance`: `accountNo`, `accountBalance`, `totalDebt`, `interestLoan`, `overdueFeeLoan`, `withdrawable`,
  `onHoldCash`, `sellUnmatched`, `sellT0..T2`, `buyUnmatched`, `buyT0..T2`, `advanceCashT0`, `advanceCashT1`,
  `holdSubscription`, `dividend`, and flags `hasInterestLoan`, `hasOverdueFeeLoan`, `hasAdvanceCashT0`, `hasAdvanceCashT1`,
  `hasDividend`. For equity accounts the server currently sends those five values as `null`; the number then reads `0`.
  A flag is `true` only when the response carried a number: use it to tell "0" from "not provided".
- `DerivativeAccountBalance`: `accountNo`, `accountBalance`, `fee`, `commission`, `interest`, `extInterest`, `loan`,
  `deliveryAmount`, `floatingPl`, `tradingPl`, `totalPl`, `withdrawable`, `cashSsi`, `validNonCashSsi`, `withdrawableSsi`,
  `cashVsdc`, `validNonCashVsdc`, `withdrawableVsdc` (`cashWithdrawableSsi` / `cashWithdrawableVsdc` deprecated).
- `EquityPosition`: `accountNo`, `symbol`, `quantity`, `blockQuantity`, `dividendQuantity`, `buyingQuantity`, `boughtQuantity`,
  `sellingQuantity`, `soldQuantity`, `t1SellQuantity`, `t2SellQuantity`, `t1BuyQuantity`, `t2BuyQuantity`, `costPrice`,
  `mortgageQuantity`, `sellableQuantity`, `restrictedQuantity`.
- `DerivativePosition`: `accountNo`, `symbol`, `long`, `short`, `net` (may be negative), `bidAvgPrice`, `askAvgPrice`,
  `tradePrice`, `floatingPl`, `tradingPl`. `AllDerivativePosition`: `openPositions`, `closedPositions`, `accountNo`.
- `EquityPPMMR` / `DerivativePPMMR`: purchasing power and margin figures, all `number` (for example `purchasingPower`,
  `marginRatio`, `ee`, `withdrawable`, `totalAssets` on equity; `marginable`, `eeSsi`, `accountRatioSsi`, `totalEquity` on
  derivatives). See `dist/index.d.ts` for the full list.
- `Order`: `accountNo`, `clientRequestId`, `orderId`, `symbol`, `side?`, `orderType?`, `price` (`number`, or a word such as
  `ATO`), `avgPrice`, `quantity`, `osQuantity?` (never sent by REST), `filledQuantity`, `cancelQuantity`, `status?`,
  `inputTime` (`yyyy/MM/dd HH:mm:ss`), `modifyTime`, `message` (rejection reason).

### 5.3 Orders

- `PlaceOrderResponse`: `orderId`, `clientRequestId`, `status` (`OrderStatus \| string`).
- `ModifyOrderResponse`: `clientModifyId`, `orderId`, `clientRequestId`, `status`.
- `CancelOrderResponse`: `clientCancelId`, `orderId`, `clientRequestId`, `status`.
- `MaxBuySellResponse`: `accountNo`, `symbol`, `maxBuyQuantity`, `maxSellQuantity`, `marginRatio?` (string), `purchasingPower?`
  (both `undefined` on derivative accounts, which is not 0); `purchasePower` deprecated.
- `BatchPlaceOrderItem`: `accountNo`, `symbol`, `side`, `quantity`, `price?`, `orderType`, `clientRequestId?`.
- `BatchCancelOrderItem`: `accountNo`, `orderId?`, `clientRequestId?` (exactly one id).
- `BatchOrderResponse`: `batchRequestId`, `results: BatchOrderResult[]` (`clientRequestId`, `orderId`, `status`, `success`,
  `errorCode`, `errorMessage`, `clientCancelId`), in request order.
- Types: `PriceLike = number | string` (price sent as a plain decimal string); `NumberLike = PriceLike` (sent as a JSON number).

### 5.4 FCO

- `FCOPlaceResponse`: `fcoId`.
- `FCOCancelResponse`: `fcoId`, `username` (**non-enumerable**: absent from `console.log`, `util.inspect`, `JSON.stringify`,
  `Object.keys` and spreads; read `response.username` explicitly and never log it).
- `FCOInfo`: `fcoId`, `clientId`, `accountNo`, `quantity`, `price` (text or a word), `priceSlip?`, `symbol`, `type?`,
  `fromDate`, `toDate`, `matchedQuantity`, `isPlaceOrder`, `status?` (`FCOStatus \| string`), `detail`, `params?: FCOParams`,
  `orderType?`.
- `FCOParams`: `stopPrice?`, `side?`, `activePrice?`, `trailingAmount?`, `tpActivePrice?`, `slActivePrice?`, `tpPrice?`,
  `slPrice?`, `tpSlip?`, `slSlip?`, `operator?`.
- `FCOListResponse`: `pageIndex`, `pageSize`, `itemsCount`, `pagesCount`, `fcoList: FCOInfo[]`.
- `FCOOrderBookResponse`: `pageIndex`, `pageSize`, `itemsCount`, `pagesCount`, `orderBook: FCOOrder[]` (`fcoId`, `accountNo`,
  `quantity`, `price`, `symbol`, `side?`, `orderType?`, `isMainOrder`, `isAttachedOrder`, `createdTime`, `updatedTime`,
  `uniqueId`, `orderId`, `matchedQuantity`, `osQuantity`, `avgPrice`, `status?`, `detail`, `type?`).
- `FCOStatusHistoryItem`: `state`, `time`, `code?`, `detail`.
- Param interfaces (used by `placeFco` on the trading WebSocket): `GTDParams`, `StopParams`, `TrailingStopParams`, `OCOParams`,
  `BullBearParams`; common fields `accountNo`, `fromDate?`, `toDate?`, `code?` (`deviceId` / `userAgent` are filled by the SDK).

### 5.5 Stream messages

- `TradeMessage`: `type`, `tradingTime`, `symbol`, `price`, `quantity`, `side` (`'B' \| 'S' \| 'U'`), `totalVolume`,
  `open?`, `high?`, `low?`, `avg?`.
- `IndexTickMessage`: `symbol`, `board`, `status`, `tradingTime`, `value?`, `change?`, `changePercent?`, counts and totals,
  `raw` (the original object; field meanings inferred from abbreviations).
- `IntervalMessage` (candles): `type` (always `trade`), `intervalTime`, `tradingTime` (text `yyyy/MM/dd HH:mm:ss`, no time
  zone), `symbol`, `open`, `high`, `low`, `close`, `volume`.
- `QuoteMessage`: `bidPrices[]`, `bidVolumes[]`, `askPrices[]`, `askVolumes[]` (best first). `OddLotMessage`: the same plus
  `price`, `quantity`. `ForeignRoomMessage`: `totalRoom`, `currentRoom`, `buyQuantity`, `buyValue`, `sellQuantity`, `sellValue`.
  `PutMessage`: `price`, `quantity`, `totalQuantity`, `totalValue`. `MarketDataMessage`: `ceiling?`, `floor?`, `refPrice?`.
- `MarketFlagMessage`: `board` (`HOSE`, `HNX`, `UPCOM` or `DER`), `tradingTime`, `flag` (raw text).
- `IndexSummaryMessage`: `index` (from the topic), `data` (server object, untouched); `indexSummaryGet(message, keys, defaultValue?)` reads it.
- `OrderStatusMessage`: `accountNo`, `clientRequestId`, `orderId`, `symbol`, `side?`, `orderType?`, `price`, `quantity`,
  `osQuantity`, `filledQuantity`, `cancelQuantity`, `status?`, `inputTime`, `modifiedTime`, `message` (= `rejectReason`),
  `avgPrice`, `rejectReason`, `systemRequestId`, `errorCode` (always `""` for now), `errorMessage`, `notifyId`,
  `connectionId`; `modifyTime` deprecated.
- `OrderMatchMessage`: `orderId`, `clientRequestId`, `symbol`, `side?`, `accountNo`, `matchPrice`, `matchQty`, `matchTime`,
  `notifyId`, `connectionId`.
- `PortfolioMessage`: `accountNo`, `symbol`, `longQty`, `shortQty`, `net`, `bidAvgPrice?`, `askAvgPrice?`, `tradePrice?`,
  `marketPrice?`, `floatingPL?`, `tradingPL?` (`floatingPl` / `tradingPl` deprecated aliases), `positionType`, `notifyId`,
  `connectionId`; `totalAsset` / `cashBalance` / `stockValue` deprecated and always `undefined`.
- `FCOOrderUpdateMessage`: `fcoId`, `processStatus?`, `matchedQuantity`, `isPlaceOrder`, `symbol`, `quantity`, `price`,
  `accountNo`, `updatedTime`, `status`, `message`, `username`, `eventType`, `type?`.
- `DataMessage` / `TradingMessage`: unions of the above plus `Record<string, unknown>` for frames without a model: always
  narrow before reading fields.

### 5.6 Fields hidden from `console.log`

`FCOInfo.clientId` and `FCOOrderUpdateMessage.username` print as `[redacted]` in `console.log` and default `util.inspect`.
They are **still printed** by `console.dir`, `console.table`, `util.inspect(x, { customInspect: false })`, `assert` failure
messages, and are still returned by direct access, `JSON.stringify`, `Object.keys` and spreads (a spread copy prints in full).
`TradingEvent` prints only its kind. This only reduces accidental logging; it is not a protection: never log these objects.

---

## 6. Enums, constants and errors

### 6.1 Enums

| Enum | Members (value) |
|---|---|
| `OrderSide` | `BUY` (`B`), `SELL` (`S`) |
| `OrderType` | `ATO`, `ATC`, `LO`, `MTL`, `MP`, `MOK`, `MAK`, `PLO` |
| `OrderStatus` | `PENDING` (`PD`), `PENDING_APPROVAL` (`WA`), `READY` (`RS`), `SENT` (`SD`), `QUEUED` (`QU`), `FILLED` (`FF`), `PARTIAL_FILLED` (`PF`), `PARTIAL_CANCELLED` (`FFPC`), `PENDING_MODIFY` (`WM`), `PENDING_CANCEL` (`WC`), `CANCELLED` (`CL`), `REJECTED` (`RJ`), `EXPIRED` (`EX`), `PRE_SESSION` (`IAV`), `SOI`, `PAS`, `CPL`, `REQUESTED` (`RQ`), `ERROR` (`ERR`) |
| `AccountType` | `EQUITY` (`Cash`), `EQUITY_MARGIN` (`Margin`), `DERIVATIVE` (`Derivative`) |
| `Board` | `HOSE`, `HNX`, `UPCOM`, `DERIVATIVES` (stream and master data only) |
| `Timeframe` | `MINUTE_1` (`1m`), `MINUTE_3` (`3m`), `MINUTE_5` (`5m`), `MINUTE_15` (`15m`), `HOUR_1` (`1h`), `DAY_1` (`1d`), `WEEK_1` (`1w`), `MONTH_1` (`1M`); `ALLOWED_TIMEFRAMES` excludes `1w` / `1M` |
| `FCOType` | `GTD` (`gtd`), `STOP` (`stop`), `STOP_LIMIT` (`stop_limit`), `TRAILING_STOP` (`trailing_stop`), `TRAILING_STOP_LIMIT` (`trailing_stop_limit`), `OCO` (`oco`), `BULL_BEAR` (`bullbear`) |
| `FCOOperator` | `GREATER`, `GREATER_OR_EQUAL`, `LESSER`, `LESSER_OR_EQUAL`, `EQUAL` (values in snake case: `greater_or_equal`, ...) |
| `FCOStatus` | `INIT`, `WAIT`, `TRI`, `TRIT`, `TER`, `FIS`, `WC`, `EXP`, `ERR` |
| `StreamingType` | `ORDER` (`orderEvent`), `ORDER_MATCH` (`orderMatchEvent`), `PORTFOLIO` (`clientPortfolioEvent`), `FCO_ORDER` (`fcoEvent`) |
| `StreamingMethod` | `SUBSCRIBE`, `UNSUBSCRIBE`, `PING_PONG`, `LIST_SUBSCRIPTION` (lower-case values) |
| `StreamingChannel` | `DATA`, `HEARTBEAT`, `TRADING` |
| `DataTopic` / `DataType` | `quote`, `trade`, `oddlot`, `market`, `room`, `put`, `indexsummary` (`DataTopic` values end in `.`) |
| `HTTPStatus` | `OK` 200, `NO_CONTENT` 204, `BAD_REQUEST` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `UNPROCESSABLE_ENTITY` 422, `TOO_MANY_REQUESTS` 429, `INTERNAL_SERVER_ERROR` 500, `BAD_GATEWAY` 502, `SERVICE_UNAVAILABLE` 503, `GATEWAY_TIMEOUT` 504 |

`FCOStatusLike`, `FCOTypeLike`, `FCOOperatorLike` = the enum member or its string value.

### 6.2 Error classes

```
SSIError (message, code?, statusCode?, responseBody? (masked), headers)
 |- APIError                      HTTP error or a body with an error code; code = server code or HTTP status text
 |   `- DuplicateRequestError     HTTP 409: clientRequestId / batchRequestId already used today
 |- AuthenticationError           HTTP 401, missing apiKey/apiSecret, no token
 |   |- ForbiddenError            HTTP 403, stream refusal {"code":403}
 |   |- SmartOTPPendingError      HTTP 202 / 401114
 |   |- SmartOTPRejectedError     401113 / 401115 / 401116
 |   `- ReauthenticationRequired  refresh impossible: new OTP needed
 |- RateLimitError                HTTP 429: retryAfterMs (ms), limit, remaining, reset (always undefined from the server)
 |- WebSocketError                connection / timeout / closed socket
 |   `- TradingWSError            error frame on the trading WebSocket: status, errorCode, serverMessage (never the signed params)
 |- ValidationError               local input check, nothing sent
 `- ConfigurationError            unknown Config option
```

Transport failures (DNS, reset, timeout after retries) are `SSIError` with `code` set to the errno or `NETWORK_ERROR`; a call
cancelled through `RequestOptions.signal` is `SSIError` with code `ERR_CANCELED`. REST 429 on a GET is waited out and retried
up to 3 times (wait = `Retry-After`, else 1 s doubling); a wait longer than 30 s is not taken and `RateLimitError` is
thrown at once. On any other verb a 429 throws at once.

### 6.3 `ServerErrorCode` (numbers the server returns in `{ code, msg }`)

| Code | Name(s) | Meaning / SDK handling |
|---|---|---|
| 400101 | `CREDENTIAL_NOT_LINKED_TO_CLIENT` | |
| 400102 / 400103 | `TWO_FA_INFO_ERROR` / `TWO_FA_INFO_MISSING` | |
| 400104 | `OTP_SEND_FAILED` = `SYMBOL_REQUIRED` | Shared value. |
| 400171 | `PUSH_APPROVAL_CREATE_FAILED` | |
| 401100 | `OTP_VERIFICATION_FAILED` | |
| 401101-401104 | `REFRESH_TOKEN_INVALID`, `REFRESH_CLIENT_MISSING`, `REFRESH_TOKEN_REVOKED_OR_EXPIRED`, `REFRESH_API_KEY_GONE` | `ReauthenticationRequired` on refresh. |
| 401105 | `INVALID_API_CREDENTIAL` = `TOKEN_WITHOUT_OTP` | Shared value. |
| 401106-401108 | `REFRESH_TOKEN_WRONG_TYPE`, `REFRESH_TOKEN_MISSING_JTI`, `REFRESH_TOKEN_MISSING_KEY_ID` | `ReauthenticationRequired` on refresh. On Data.Api / Portal.Api these numbers mean trading OTP / device token errors. |
| 401113 | `PUSH_APPROVAL_NOT_FOUND` | `SmartOTPRejectedError`. |
| 401114 | `PUSH_APPROVAL_PENDING` = `SMART_OTP_PENDING` | Arrives as HTTP 202: `SmartOTPPendingError`. |
| 401115 / 401116 | `PUSH_APPROVAL_REJECTED` / `PUSH_APPROVAL_FOREIGN_TRANSACTION` | `SmartOTPRejectedError`. |
| 403100 | `NO_SCOPE_GRANTED` | |
| 401006 / 401008 / 401013 | `SIGNATURE_MISSING` / `SIGNATURE_BODY_EMPTY` / `SIGNATURE_MISMATCH` = `SIGNATURE_INVALID` | Signature refused: never re-sent. |
| 400107 | `MODIFY_PRICE_AND_QUANTITY` | |
| 400111 | `REPLAY_WINDOW_EXCEEDED` | Batch time outside the server window. |
| 400006 | `SYMBOL_INVALID_CHARACTERS` | |
| 400202 / 400208 / 400210 / 400213 | `FROM_AFTER_TO` / `BOARD_NOT_ALLOWED` / `TIMEFRAME_NOT_SUPPORTED` / `DATE_FORMAT_INVALID` | |
| 504207-504209 | `INDEX_SUMMARY_NEEDS_ONE_OF`, `SECURITIES_INFO_NEEDS_ONE_OF`, `SECURITIES_SUMMARY_NEEDS_SYMBOL_XOR_INDEX` | |
| 499 | `REQUEST_CANCELLED` | REST: HTTP 400 with code 499. |
| 500100 / 500101 | `TOKEN_CLIENT_ID_MISMATCH` / `TOKEN_SCOPES_CLAIM_MISSING` | Meaning differs between APIs. |

Branch on the number **and** the API, not on the enum name alone. A reverse lookup of a shared value returns the later name.

### 6.4 Internal constants (values for reference)

`DEFAULT_API_URL` `https://api.ssi.com.vn`, `DEFAULT_STREAMING_URL` `wss://stream.ssi.com.vn/ws/v3`, trading WS path
`/ws/v3/trading`, `MAX_CLIENT_REQUEST_ID_LENGTH` 20, `MAX_BATCH_ORDERS` 20, `WS_RECONNECT_MAX_DELAY_MS` 60000,
`WS_RATE_LIMIT_BACKOFF_MS` 30000, `WS_RATE_LIMIT_MAX_WAIT_MS` 180000, `WS_TOKEN_REFRESH_LEAD_MS` 60000,
`WS_TOKEN_REFRESH_MAX_WAIT_MS` 86400000, `WS_TOKEN_REFRESH_MIN_INTERVAL_MS` 30000, `WS_SERVER_MAX_CONNECTIONS` 10,
`WS_MAX_FRAME_BYTES` 4000, token expiry skew 30 s, close reason cut at 120 characters / 123 bytes.
These are not part of the package root exports; do not import them, use the documented options instead.

---

## 7. Streaming and trading WebSocket behaviour

### 7.1 Topics (stream)

- Topic types: `trade`, `trade.index`, `quote`, `room`, `put`, `oddlot`, `market`, `indexsummary`, `order`, `portfolio`
  (see `TOPIC_TYPES`). `asset.*` / `margin.*` are not live and are refused.
- A filter `A-B-C` is a **list** of codes (`trade.ACB-SSI-HPG@tick` = ACB, SSI, HPG), not a range: at most 100 distinct codes,
  each 1-64 letters, digits or `_`; upper-cased. A comma list is refused (use `buildTopics`). Every code counts toward the
  server's 100 subscriptions per connection.
- Intervals: `tick`, `1m`, `5m`, only on `trade` and `trade.index`. `@*` fans one index or exchange out to its symbols
  (`trade.VN30@*`, `quote.HOSE@*`) on `trade`, `quote`, `room`, `put`, `oddlot`, never with a list.
- `order` / `portfolio` take `*` or one account key, never split on `-`.
- Invalid input throws `ValidationError` before sending; the message does not repeat the filter.

### 7.2 Connection, reconnect and token refresh (stream)

- `connect()` opens one socket with the bearer token in the header (`wss://` required). The server allows 10 sockets per
  client; the SDK always closes the old socket before opening a new one.
- Handshake 401 / 403 or a `{"code":401|403}` refusal: the SDK forces one token refresh and tries again; a second refusal
  ends the connection with `AuthenticationError` (401) or `ForbiddenError` (403), reported through `lastError`,
  `onConnection({ state: 'failed' })` and `connect()` / `wait()`.
- 429 (handshake or refusal frame): waits `retryAfter` clamped to **30 s - 3 min** (missing, negative, NaN or infinite = 30 s;
  the server does not send `retryAfter` today).
- Other drops with `autoReconnect: true`: exponential back-off `retryDelayMs x 2^n`, capped at 60 s, then a random 50-100 %
  of it (with the defaults: 1-2 s, 2-4 s, 4-8 s, 8-16 s, 16-32 s, ...; the count restarts after a connection that stayed up 10 s),
  a fresh token each time, then re-subscribe. At most 100 topics are re-sent (warning when more were remembered).
  Missed messages are **not** replayed: after `reconnected`, fetch a REST snapshot (order book, positions, balances).
- Proactive refresh: the socket is re-opened with a new token `WS_TOKEN_REFRESH_LEAD_MS` (60 s) before the credentials
  expire (the server only checks the JWT at connect). One timer wait is at most 24 h; a longer expiry is waited out in 24 h
  steps on the same socket. Two proactive refreshes are at least 30 s apart (monotonic clock); an unknown expiry means no
  proactive refresh.
- `Stream.updateToken(token)` sets a static token for the next connect; normally not needed.
- Frames that are not a JSON object are dropped (only their size is logged at debug level). A callback that throws is logged
  and does not stop the stream.

### 7.3 Close information (both WebSockets)

`onClose(info: CloseInfo)` and `lastCloseInfo` (`{ code, reason }`) report a close caused by the server or a drop
(code 1006 when there was no close frame). They are **not** called for your own `disconnect()` / `close()`, for a socket the SDK
cycles itself (token refresh), or when the server refuses the handshake (you get `AuthenticationError`, `ForbiddenError` or
`TradingWSError` instead). `reason` is cleaned and cut to 120 characters / 123 bytes: show it to humans, never branch on it.
Errors thrown by the callback are swallowed. A trading command waiting when the socket closes fails with `WebSocketError`
ending in `(code N, reason "...")`.

### 7.4 Trading WebSocket

- Opened by `asyncTradingWs(auth, options?)`; it does **not** reconnect. After a close, open a new one with
  `asyncTradingWs` and re-subscribe. A refusal after the upgrade (401 / 403 / 429 / 500 frame within `handshakeGraceMs`) is
  thrown as `TradingWSError` (its `status` is the code, for example 403), not `ForbiddenError`.
- Signed commands (`order.place`, `order.amend`, `order.cancel`, `order.batchNew`, `order.batchCancel`, `fco.place`,
  `fco.cancel`; see `MUTATING_METHODS`) are signed **hex** with `signatureEncoding: 'auto'`. A refused signature
  (401006 / 401008 / 401013) throws `TradingWSError` at once with the server's status and code, and the command is **not
  re-sent** in any mode: the order was not executed; fix `Config.privateKey` and decide yourself whether to send again.
- A command that times out is not retried: it may still have been executed. Look the order up (order book / order events)
  by `clientRequestId` before sending anything again.
- Events: set `ws.client.onEvent`. `tradingEventFromFrame(frame)` returns a `TradingEvent` (`channel`, `topic`, `data`,
  `kind`: `order` / `portfolio` / `unknown`) or `null`; do not log its `topic` or `data` (they hold account numbers).
- `subscribe...WithAck` waits for the server ack and returns `SubscribeAckResult`:
  `{ method, channel, status: 'ok', message, subscribed: number | null, rejected: { category, count }[], partial, unparsed? }`.
  `status` is allowlisted to `ok` / `error`; `error` or any other value throws `TradingWSError` (`errorCode` `SUBSCRIBE_ERROR`).
  A partly refused subscribe is still `ok`: check `partial` / `rejected` (categories `Invalid`, `Denied (scope)`,
  `Denied (account)`, `Rejected (subscription limit reached)`). `message` is built by the SDK, never the server text (topic
  names are account numbers); `unparsed: true` means part of the text was dropped, treat the result as incomplete.
  Calls run one at a time; no ack within `timeoutMs` throws `WebSocketError`. The ack has no `id`: after a timeout, wait and
  re-check before subscribing the same channel again, and do not run a plain `subscribe` on the same channel at the same time.
- `TradingWSResponse.serverProcessingTime` (ms) and `receivedTime` are present only on the direct reply to a command.

---

## 8. Safety rules for generated integration code

1. **Secrets come from the environment or a vault, and the program fails fast when one is missing.** `Config` does not
   reject an empty `apiKey`, `apiSecret` or `privateKey`; an empty `apiSecret` is only noticed at the first auth call. Check
   them yourself at start-up, without printing their values, and never fall back to a hard-coded default.
2. **Never log** access / refresh tokens, OTP, Smart OTP `transactionId`, `apiSecret`, `privateKey`, signatures, account
   numbers, `FCOInfo.clientId`, `username` fields, topic names that contain an account, or whole SDK objects / error bodies.
   Mask with `mask()` / `redact()` first. Show end users a generic message, not `responseBody` or `serverMessage`.
3. **Never retry an order, cancel, FCO or batch automatically**, and never wrap them in a generic retry helper. After a
   timeout, network error, 5xx or refused signature, look the order up by `clientRequestId` (`getTodayOrders`, order events)
   and let a human or explicit business logic decide. Always pass your own `clientRequestId` (<= 20 characters) so this lookup
   is possible; a reused id gives `DuplicateRequestError`, which means "the first one may be live", not "retry".
4. **Validate prices yourself before `placeOrder`.** The SDK refuses negative, NaN and infinite prices but accepts `0` for any
   order type: require `price > 0` for `LO` / `PLO`, a valid tick and the day's ceiling / floor (`getMasterData()`) before calling.
   `quantity` must be a positive integer (lot size from `getSecuritiesInfo`).
5. **Money is `number` (double).** Do not add or multiply amounts with floats. Send prices as plain decimal strings
   (`'25000'`, `'25.5'`); compute with integer minor units or a decimal library; use the `...Raw` text fields when you need
   the exact server value. Integers above 2^53 lose precision (for example a 64-bit `notifyId`).
6. **Authorise in your own application.** The SDK acts with whatever credentials it holds: never take `accountNo`, price or
   quantity from an untrusted client without checking that the caller owns the account and is allowed the amount.
7. **Cancel and time-box calls.** High-level service methods do not take an `AbortSignal`, except the four `downloadOhlc*`
   methods, which accept `options.signal`. For a cancellable read use
   `auth.restClient.request('GET', path, { signal })` (advanced) or race the call against your own timeout and treat the
   result as unknown. Remember a GET may take up to 4 calls plus 15 s of retry waits (`maxGetRetries: 0` to turn this off),
   and never abandon-and-resend an order.
8. **Keep TLS on.** Do not point the SDK at `http://` or `ws://` hosts, do not disable certificate checks.
9. **Use the enums** (`OrderSide.BUY`, `OrderType.LO`, `FCOOperator.GREATER_OR_EQUAL`, `Timeframe.DAY_1`) and handle the
   raw-string fallback of enum fields in responses.
10. **`await` every stream call** and handle `onConnection({ state: 'failed' })` / `lastError`; after `reconnected`,
    resynchronise from REST.
11. Dates: FCO creation `YYYY/MM/DD HH:MM:SS`; FCO list, order history, `queryOrderBook` and market data `YYYY/MM/DD`.
12. Final decisions on orders, limits and money movements stay with the responsible person; generated code should not
    place real orders without an explicit, reviewed trigger. Test your own integration code against a non-production
    environment or with fakes before going live.

---

## 9. Examples (TypeScript)

All values in `YOUR_*` form are placeholders. Read real values from the environment.

### 9.1 Configuration with fail-fast secrets

```typescript
import { Auth, Config } from '@ssi.developer/ssi-sdk';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`); // name only, never the value
  return value;
}

const config = new Config({
  apiKey: requiredEnv('SSI_API_KEY'),         // YOUR_API_KEY
  apiSecret: requiredEnv('SSI_API_SECRET'),   // YOUR_API_SECRET
  privateKey: requiredEnv('SSI_PRIVATE_KEY'), // YOUR_BASE64_XML_RSA_KEY (only for orders / FCO)
  clientId: process.env.SSI_CLIENT_ID,        // YOUR_CLIENT_ID
  maxGetRetries: 3,
  acceptLanguage: 'vi',
});
export const auth = new Auth(config);
```

### 9.2 Market data

```typescript
import { Data, Timeframe } from '@ssi.developer/ssi-sdk';

await auth.authenticate(); // market data needs no OTP
const data = new Data(auth);

const bars = await data.marketData.getOhlcAll('SSI', Timeframe.DAY_1, '2026/11/01', '2026/11/30', 1000, true);
for (const bar of bars) {
  console.log(bar.tradingDate, bar.closePriceRaw); // exact text of the close price
}
for await (const bar of data.marketData.iterOhlc('SSI', '1m')) {
  // today's 1-minute bars, newest first
}
const master = await data.marketData.getMasterData(); // ceiling / floor / reference prices
```

OHLC Parquet files (Node only; the SDK saves the files but does not read them):

```typescript
import { Timeframe, type OhlcFile } from '@ssi.developer/ssi-sdk';

const dir = './ohlc';
const week: OhlcFile[] = await data.marketData.downloadOhlcByDate('SSI', Timeframe.MINUTE_1, '2026/11/10', dir);
const range = await data.marketData.downloadOhlcByRange('SSI', '15m', '2026/10/01', '2026/11/30', dir, { overwrite: true });
const year = await data.marketData.downloadOhlcByYear('SSI', Timeframe.MINUTE_15, 2025, dir, { maxRequests: 20 });
const daily = await data.marketData.downloadOhlcDailyHistory('SSI', dir, { signal: AbortSignal.timeout(10 * 60_000) });
for (const f of week) console.log(f.path, f.periodStart, f.periodEnd, f.sizeBytes, f.alreadyExisted);
```

### 9.3 OTP login, Smart OTP and token handling

```typescript
import { AuthenticationError, ForbiddenError, ReauthenticationRequired } from '@ssi.developer/ssi-sdk';

const otpInfo = await auth.requestOtpTyped();
if (otpInfo.transactionId) {
  await auth.ensureAuthenticated(undefined, otpInfo.transactionId); // waits for approval on the device
} else {
  const otp = await askUserForOtp(); // your own UI function; never log the OTP
  await auth.ensureAuthenticated(otp);
}

async function withSession<T>(read: () => Promise<T>): Promise<T> {
  await auth.ensureAuthenticated(); // refreshes when needed; REST never refreshes by itself
  try {
    return await read();
  } catch (e) {
    if (e instanceof ForbiddenError) throw e;            // not allowed: renewing will not help
    if (e instanceof ReauthenticationRequired) throw e;  // ask the user for a new OTP
    if (e instanceof AuthenticationError) {
      await auth.refresh();                              // then retry READ calls only
      return read();
    }
    throw e;
  }
}
```

### 9.4 Placing and following an order (REST)

```typescript
import { Trading, OrderSide, OrderType, DuplicateRequestError, ValidationError, generateRequestId } from '@ssi.developer/ssi-sdk';

const trading = new Trading(auth);
const accountNo = 'YOUR_ACCOUNT_NO';
const price = '25000'; // decimal string, not a float computation
if (!(Number(price) > 0)) throw new ValidationError('price must be > 0'); // the SDK accepts 0

const clientRequestId = generateRequestId(); // 20 random characters; keep it to look the order up
try {
  const ack = await trading.trading.placeOrder(accountNo, 'SSI', OrderSide.BUY, 100, price, OrderType.LO, clientRequestId);
  console.log('order accepted', ack.status); // do not log accountNo
} catch (e) {
  if (e instanceof ValidationError) throw e; // rejected locally, nothing was sent
  if (e instanceof DuplicateRequestError) {
    // the first order with this id may be live: look it up, do not resend
  }
  // timeout / network error: outcome unknown. Look it up; never resend automatically.
  const today = await trading.portfolio.getTodayOrders(accountNo);
  const found = today.find((o) => o.clientRequestId === clientRequestId);
  if (!found) {
    // escalate to a human / explicit business rule
  }
}
```

### 9.5 FCO conditional order

```typescript
import { FCOOperator, OrderSide, fromBeginningOfDay } from '@ssi.developer/ssi-sdk';

const fromDate = fromBeginningOfDay();     // 'YYYY/MM/DD 00:00:00'
const toDate = '2026/12/31 23:59:59';      // at most 31 days after fromDate
const { fcoId } = await trading.trading.placeFcoStop(
  'YOUR_ACCOUNT_NO', 'SSI', OrderSide.SELL, 100, '24000', FCOOperator.LESSER_OR_EQUAL, fromDate, toDate,
);
const page1 = await trading.trading.getFcoByDate('YOUR_ACCOUNT_NO', '2026/12/01', '2026/12/31', 1, 50); // dates only
const history = await trading.trading.getFcoStatusHistory(fcoId);
```

### 9.6 Streaming

```typescript
import { Stream, Board } from '@ssi.developer/ssi-sdk';

const stream = new Stream(auth);
const s = stream.streaming;
s.onData = (m) => { /* narrow the union before reading fields */ };
s.onOrder = (m) => console.log('order', m.orderId, m.status);
s.onConnection = async (e) => {
  if (e.state === 'reconnected') await resyncFromRest(); // your own function: missed messages are not replayed
  if (e.state === 'failed') console.error('stream failed', e.error?.name);
};
s.onClose = (info) => console.warn('server closed', info.code);

await s.connect();
await s.subscribeTrades(['SSI', 'HPG']);
await s.subscribeSymbolOhlcv(['SSI'], '1m');
await s.subscribeBoard([Board.HOSE]);
await s.subscribeOrderStatus('YOUR_ACCOUNT_NO');
await s.wait();            // until the stream ends for good
await stream.disconnect();
```

### 9.7 Trading WebSocket

```typescript
import { asyncTradingWs, tradingEventFromFrame, OrderSide, OrderType, TradingWSError } from '@ssi.developer/ssi-sdk';

await auth.ensureAuthenticated();
const ws = await asyncTradingWs(auth); // signatureEncoding 'auto' = hex
ws.client.onEvent = (frame) => {
  const event = tradingEventFromFrame(frame);
  if (event?.kind === 'order') handleOrderEvent(event.data); // your own handler; do not log event.topic / data
};
ws.onClose = (info) => console.warn('trading socket closed', info.code); // reopen with asyncTradingWs

const ack = await ws.subscribeOrderEventsWithAck('YOUR_ACCOUNT_NO');
if (ack.partial || ack.unparsed) console.warn('subscription incomplete', ack.rejected);

try {
  const placed = await ws.placeOrder('YOUR_ACCOUNT_NO', 'SSI', OrderSide.BUY, 100, '25000', OrderType.LO, 'YOUR_REQ_ID');
  // placed.status is 'PD': the outcome arrives on order events
} catch (e) {
  if (e instanceof TradingWSError && ['401006', '401008', '401013'].includes(String(e.errorCode))) {
    // signature refused: not executed, not re-sent. Check the private key.
  }
}
const book = await ws.queryOrderBook('YOUR_ACCOUNT_NO', { fromDate: '2026/12/01', toDate: '2026/12/08' });
await ws.close();
```

---

## 10. Upgrading from 3.3.2, and known limitations

### 10.1 Behaviour changes in 3.4.2

- **REST GET retried by default**: up to `maxGetRetries` (3) times on 502 / 503 / 504, connection errors and timeouts; waits up
  to 5 s each and 15 s in total. GET timeout retries now share this budget (before: up to 5 timeout retries with waits up to
  32 s). `maxGetRetries: 0` restores "no retry". POST / PUT / DELETE are still never retried.
- **Data API fails closed**: a body whose `code` is not 200 / 204 throws `APIError` even with rows (`{"code":500}` used to
  return `[]`). Index / securities-by-board methods now return rows for `{"data":[...]}` and `[]` for a bare 204.
- **Trading WebSocket signatures**: `auto` signs hex from the first frame and never re-sends (before: base64 first, then one
  hex resend). A 401006 / 401008 / 401013 now means "not executed, not retried". If you set `'base64'`, switch to `'auto'` or `'hex'`.
- **Topic filter `a-b` is a list**, not a range (max 100 codes, 1-64 characters, `_` allowed, never with `@*`).
- **FCO list dates only**: `getFcoByDate` / `listFco` reject a date with a time (`ValidationError`).
- **`queryOrderBook` requires `fromDate` and `toDate`**.
- **`getIndexSummaryHistorical` / `getBoardSummaryHistorical` check `tradingDate`** locally (`yyyy/MM/dd`, real date).
- 403 is now `ForbiddenError` (subclass of `AuthenticationError`) on REST and for a stream `{"code":403}` refusal (was a 401
  `AuthenticationError`). The trading WebSocket still uses `TradingWSError`.
- Stream 429 wait clamped to 30 s - 3 min; token-refresh timer capped at 24 h per wait; proactive refreshes at least 30 s
  apart; reconnect delay no longer `NaN` / `Infinity` with `retryDelayMs: 0`.
- `FCOInfo.clientId` / `FCOOrderUpdateMessage.username` print `[redacted]` in `console.log`.
- `OrderStatusMessage.notifyId` / `OrderMatchMessage.notifyId` are `"0"` when the server sends 0 (were `""`).
- **OHLC download errors are cleaned**: the message, `responseBody` and `cause` of an error from the listing step or the file download no
  longer contain a `Bearer <value>`, a `token=<value>` or a link echoed by the server (section 4.2). `error.headers` of a listing-step error still holds the server's headers.

### 10.2 Additions in 3.4.2

`maxGetRetries`, `acceptLanguage`, `RequestOptions.signal`, `ForbiddenError`, `CloseInfo` / `onClose` / `lastCloseInfo`,
`subscribeOrderEventsWithAck` / `subscribePortfolioEventsWithAck` / `TradingWSClient.subscribeWithAck`, typed trading WebSocket
`placeBatchOrders` / `cancelBatchOrders`, `fcoOrderBook` paging, `PositionQueryOptions` / `OrderBookQueryOptions` on the
portfolio calls, `PortfolioMessage.notifyId` / `connectionId` / `floatingPL` / `tradingPL`, `FCOCancelResponse.username`,
`TradingWSResponse.serverProcessingTime`, `TradingEvent` / `tradingEventFromFrame`, `StreamingType.FCO_ORDER`, six new
`ServerErrorCode` names, `EquityAccountBalance.has*` flags, 41 `...Raw` text fields on market data models, `downloadOhlcByDate` / `downloadOhlcByRange` /
`downloadOhlcByYear` / `downloadOhlcDailyHistory` with `OhlcFile` / `OhlcDownloadOptions` and `Config.downloadHosts`.

Removed in 3.4.2: `downloadOhlc1Minute` / `downloadOhlc1Day` (they always threw; no alias, so a call now fails because the
method does not exist).

Deprecated in 3.4.2: `PortfolioMessage.floatingPl` / `tradingPl` (use `floatingPL` / `tradingPL`), `SecuritiesInfo.index`,
`SecuritiesSummary.ceiling` / `floor` / `refPrice` (always `undefined`).

### 10.3 Known limitations

- `placeOrder` / trading WebSocket `placeOrder` accept a price of `0` for priced order types (section 8, rule 4).
- `apiSecret` (and `apiKey`, `privateKey`) are not checked when the `Config` is built.
- An unknown `signatureEncoding` is not rejected at construction; it fails at the first signed command.
- Response money is `number`; exact values only through `...Raw` (market data). OHLC `volume` is cut to an integer.
- Integers above 2^53 (for example a 64-bit `notifyId`) lose precision because frames go through `JSON.parse`.
- High-level methods take no `AbortSignal`, except the four `downloadOhlc*` methods, which accept `options.signal`; for the other methods the wait after an HTTP 429 is not interrupted by `signal`.
- `getTodayOrders` / `getHistoricalOrders` fetch one page of up to 1000 orders. REST FCO lists return one page and
  `pagesCount` can miss the last partial page.
- REST batch `results[].success` uses `Boolean(...)` (`"false"` reads `true`); the trading WebSocket typed batch is strict.
- `maxBatchOrders`: SDK default 20, server code default 50, production value not confirmed. An invalid value silently becomes 20.
- `Config.proxy` applies to REST only, not to the WebSockets.
- The trading WebSocket does not reconnect; the stream does not replay missed messages.
- `subscribeWithAck`: the ack has no `id`, so a late ack after a timeout can be taken by the next subscribe on the same channel.
- Four pairs of `ServerErrorCode` names share a value (400104, 401105, 401114, 401013); the meaning of 401106-401108 and
  500100 / 500101 differs between APIs.
- `FCOInfo.clientId` / `username` hiding is cosmetic (section 5.6).
- `getOhlc1WeekHistorical` / `getOhlc1MonthHistorical` always throw.
- OHLC file download: not verified against a live server; Node only; the files can hold rows outside the requested range; the
  Parquet schema (column names) is not documented here: take it from the data provider.
- `OrderStatusMessage.errorCode` is always `""`: read `rejectReason` / `errorMessage`.
- Statements about the server come from the FastConnect source code of version 3.4.2 and were not confirmed against the
  deployed environment.
