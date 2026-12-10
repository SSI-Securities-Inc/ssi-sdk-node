# Changelog

All notable changes to `@ssi.developer/ssi-sdk` (Node.js / TypeScript). The version lives in `package.json`
and `src/version.ts` (kept in sync by `npm run sync-version`, which runs before every build).

Version 3.3.0 brings the Node SDK in line with `ssi-sdk-python` 3.3.0 (the source of truth for behaviour).
Items marked **BREAKING** change behaviour callers may depend on; the rest are additive or fixes.
Renamed members keep their old name as a deprecated alias, except the duration options and fields renamed to `...Ms`
(see the BREAKING entry under Changed), which have no alias.

Units: every duration the SDK defines is **milliseconds** and its name ends in `Ms`; `Token.expiresAt` is epoch
**seconds** (it is the server value).

## 3.4.2 - 2026-12-07

This release changes some **default behaviour** (see "Changed", marked **DEFAULT CHANGE**) and makes several
parsers fail closed. Two methods that always threw are removed (see "Removed"); everything else is additive.
Not yet verified against a live server; this includes the OHLC file download below.

### Added
- **OHLC file download (Node only)**: four new `MarketDataService` methods that ask the server for download links and save the Parquet
  files to a directory: `downloadOhlcByDate(symbol, timeframe, date, destDir, options?)`,
  `downloadOhlcByRange(symbol, timeframe, fromDate, toDate, destDir, options?)`,
  `downloadOhlcByYear(symbol, timeframe, year, destDir, options?)` and `downloadOhlcDailyHistory(symbol, destDir, options?)`.
  All return `Promise<OhlcFile[]>`.
  - `timeframe` is `1m` or `15m` (`Timeframe` member or the string); 1d is only available through `downloadOhlcDailyHistory`.
    Dates are `YYYY/MM/DD`; `toDate`, `date` and a `year` in the future are refused (today is counted in Vietnam time).
  - Files come whole: a week (1m), a month (15m) or the whole history (1d), so they can hold rows outside the range you asked for.
    The SDK does not read Parquet; filter the rows yourself. No data in the range gives `[]`.
  - Files are downloaded one after another. An existing file is kept unless `overwrite: true`. The first error stops the call;
    files that were finished stay on disk and no partial result is returned.
  - The download link carries a token, so the SDK never logs it, never puts it in an error or a result, and never follows a redirect.
    The access token goes only to a host allowed by the link check.
- **`OhlcFile`** (exported type): `{ path, symbol, timeframe, periodStart, periodEnd, sizeBytes, alreadyExisted }`.
  `periodStart` / `periodEnd` are `YYYY-MM-DD` strings, or `null` for the 1d history.
- **`OhlcDownloadOptions`** (exported type, all optional): `overwrite` (default `false`), `signal` (`AbortSignal`),
  `maxFileBytes` (default 2 GiB), `maxRequests` (default 60), `fileTimeoutMs` (default 30 minutes, the total time for one file
  including retries). An unknown key throws `ValidationError`.
- **`Config.downloadHosts`** (`string[]`, at most 16 entries, each `host` or `host:port`, default empty): extra hosts that a
  download link may point to. By default only the host of `apiUrl` is accepted, and an IP literal only when it is listed here.
  An invalid entry throws `ValidationError` from the `Config` constructor, and the message never contains the value.
  It is a `Config` setting only, not an option of a single call.
- **REST GET retry setting `maxGetRetries`** (see the DEFAULT CHANGE under Changed): integer 0-10, default 3, `0` turns it off.
  `undefined` or `null` means the default; any other value (negative, a fraction, above 10, a non-number) throws `ValidationError`
  from the `Config` constructor, and the message never contains the value. `RequestOptions.retry: false` on a GET turns off every
  retry for that call (502 / 503 / 504 and connection errors as well as timeouts).
  `RequestOptions.signal` (an `AbortSignal`) cancels a REST call and stops the wait between GET retries (the wait after an
  HTTP 429 is not interrupted). A cancelled call fails with an `SSIError` whose code is `ERR_CANCELED`.
- **`ForbiddenError`** (extends `AuthenticationError`): thrown for HTTP 403 on REST and for a `{"code":403}` refusal on the
  stream WebSocket. Code that catches `AuthenticationError` still catches it; 401 is unchanged. The trading WebSocket keeps
  `TradingWSError` (its `status` is 403), so existing `catch` blocks for it keep working.
- **`acceptLanguage` config option (opt-in)**: one language tag (`"vi"`, `"en"`, `"en-US"`: ASCII letters, digits and `-`, at
  most 35 characters). When set, every REST request carries one `Accept-Language` header; the server looks for `vi` and
  otherwise answers in English. Default: no header. An empty string means not set. Any other value (spaces, control
  characters, CR/LF, `,`, `;`, `=`, `_`, `*`, non-ASCII, a non-string) throws `ValidationError` from the `Config` constructor
  (so from `new Auth` too); the message never contains the value. Not sent on the stream or trading WebSocket.
- **Close information (`CloseInfo`, `onClose`, `lastCloseInfo`)**: `CloseInfo { code, reason }` (exported type).
  `client.streaming.onClose` / `lastCloseInfo` and `TradingWSService.onClose` / `lastCloseInfo` (also on `WebSocketClient` /
  `TradingWSClient`) are called once when the server ends the connection; the code is 1006 when the socket drops without a
  close frame. They are **not** called for a close you start yourself, and **not** called when the server refuses the
  connection during the handshake (HTTP 403, or close 1008 as the refusal): then the error you get is `AuthenticationError`,
  `ForbiddenError` or `TradingWSError`. The reason is the server's short text, cleaned (control characters removed, at most
  120 characters / 123 bytes); it is informational, not a contract. A trading command still waiting when the server closes
  the socket fails with the same `WebSocketError`, now ending in `(code 1008, reason "...")`. Logs: 1000/1001 at info, any
  other code at warn. Reconnect behaviour is unchanged.
- **`subscribeWithAck`** on the trading WebSocket: `TradingWSClient.subscribeWithAck(channel, topics, { timeoutMs? })`,
  `TradingWSService.subscribeOrderEventsWithAck(accountNo, options?)` and `subscribePortfolioEventsWithAck(accountNo, options?)`.
  They wait for the server's ack and return `SubscribeAckResult { method, channel, status, message, subscribed, rejected[], partial, unparsed? }`.
  The types `SubscribeAckResult`, `SubscribeAckRejection` (one entry of `rejected[]`), `SubscribeRejectCategory` and
  `SubscribeAckOptions` (`{ timeoutMs? }`) are exported from the package entry.
  - `status` is only `ok` or `error` (case-insensitive, trimmed, returned in lower case). `error`, or any other value
    (missing, empty, too long, control characters, `denied`...), throws `TradingWSError` (`errorCode` `SUBSCRIBE_ERROR`).
    No ack within `timeoutMs` (default `requestTimeoutMs`) or a close while waiting throws `WebSocketError`.
  - `message` is built by the SDK from the parts it recognised (for example `Subscribed to 2 topic(s). Denied (account): 1 topic(s)`),
    not the server's text, because the server writes topic names (account numbers) into that text; it is empty when nothing was
    recognised. Use `subscribed`, `rejected` and `partial` instead of reading `message`. `unparsed` is only present, and `true`,
    when part of the server text was not recognised and was dropped: treat the result as incomplete.
  - A partly refused subscribe still has `status: "ok"`: check `partial` and `rejected`. Categories: `Invalid`,
    `Denied (scope)`, `Denied (account)`, `Rejected (subscription limit reached)`. Topic names are never in the result, the error or the log.
  - Calls run one after another. The existing `subscribe*` methods are unchanged and do not wait. See Known limitations for the ack-matching limit.
- **Trading WebSocket batch with types**: `TradingWSService.placeBatchOrders(orders)` and `cancelBatchOrders(orders)` return
  `BatchOrderResponse { batchRequestId, results[] }`. `results[].success` is `true` only for the JSON boolean `true`
  (the text `"false"`, the number 1, `"true"`, null or missing all give `false`); an unexpected `result` gives an empty `results`.
  `success: true` only means the server accepted the order; the final state of each order arrives in order events
  (`subscribeOrderEvents`). `batchNewOrders` / `batchCancelOrders` are unchanged and still return the raw response.
  The REST `Trading.placeBatchOrders` / `cancelBatchOrders` keep their older `Boolean(...)` parsing of `success`, so there the text `"false"` is still read as true.
- **`fcoOrderBook(fcoId, pageIndex?, pageSize?)`** on the trading WebSocket takes optional paging (defaults 1 and 10, as before). `undefined` or `null` uses the defaults; any other value that is not an integer >= 1 throws `ValidationError` before sending.
  The SDK sets no upper bound for `pageSize` (the server validator has none).
- `PortfolioService`: the four position methods take `options?: { querySummary?: boolean }` (default `true`), and
  `getTodayOrders` / `getHistoricalOrders` take `options?: { symbol?, orderStatus? }` (not sent when empty). A non-boolean
  `querySummary` or a non-string `symbol` / `orderStatus` throws `ValidationError`. Old calls are unchanged. The values go to the server as given.
- `PortfolioMessage.notifyId` and `connectionId` (text; empty when missing or null; `notifyId` 0 gives `"0"`).
- `FCOCancelResponse.username` (text; empty when missing). It is a non-enumerable property, so it does not show in
  `console.log`, `JSON.stringify`, `Object.keys` or spread; read it as `response.username` and do not log it.
- Trading WebSocket: `TradingWSResponse.serverProcessingTime` (milliseconds, `undefined` when missing; only on the direct reply to a
  command, not on pushes, subscribe acks or refusals). `TradingEvent` (class), `TradingEventKind` and `tradingEventFromFrame(frame)`
  are exported from the package entry: a broadcast frame `{channel, topic, data}` received through `client.onEvent` becomes an
  event with `kind` `order`, `portfolio` or `unknown`; `data` is kept as decoded. `toString()` and `util.inspect` print only the kind (the topic holds an account number).
- `StreamingType.FCO_ORDER` (`'fcoEvent'`).
- `ServerErrorCode` names for six codes: `REFRESH_TOKEN_WRONG_TYPE` (401106), `REFRESH_TOKEN_MISSING_JTI` (401107),
  `REFRESH_TOKEN_MISSING_KEY_ID` (401108), `REQUEST_CANCELLED` (499), `TOKEN_CLIENT_ID_MISMATCH` (500100) and
  `TOKEN_SCOPES_CLAIM_MISSING` (500101). The names come from the English `msg` of the server's error-code mapping. The
  meaning of these numbers is **not the same on every API**: the mapping files of Data.Api and Portal.Api give 401106-401108 the
  meaning "trading OTP invalid / expired / device token missing", and 500100 / 500101 are "internal error at the trading
  engine / order router" there (even in the Consumer.Api mapping the Vietnamese text of 500100 / 500101 says so). The refresh-token
  meaning is only confirmed where the code is raised (the auth refresh route). On REST, 499 arrives as HTTP 400 with `code` 499; on the trading WebSocket the frame status is 499.
  Branch on the code number and the API, not on the name alone. 401106-401108 are part of the set that needs a new OTP
  (`REFRESH_REAUTH_CODES`); 499 and 5001xx do not change how the SDK maps or retries errors. The meaning is not confirmed by the server team.
- `EquityAccountBalance` has five flags: `hasInterestLoan`, `hasOverdueFeeLoan`, `hasAdvanceCashT0`, `hasAdvanceCashT1`, `hasDividend`.
  For equity accounts the server currently sends `interestLoan`, `overdueFeeLoan`, `advancedCashT0`, `advancedCashT1` and `dividend`
  as `null` (or leaves them out), and the numeric properties then read `0`, the same as a real 0. A flag is `true` only when that
  response carried a number, so use it to tell "0" from "not provided". Types and defaults of the numeric properties are unchanged.
- **41 text fields `<field>Raw?: string`** on `OHLCData`, `MarketIndexSummary`, `SecuritiesSummary` and `SecuritiesInfo` (for example
  `openPriceRaw`, `volumeRaw`, `indexValueRaw`, `iNavRaw`): the price or value exactly as the Data API sent it (`""` when missing or null).
  The existing `number` fields are unchanged and approximate; use the `...Raw` text (or a decimal library) when you need exact decimals.
  A JSON number from the server is converted to its text, and digits that `JSON.parse` already rounded cannot be recovered. They are optional in the type, although the SDK always sets them.
- `PortfolioMessage.floatingPL` and `tradingPL` (the wire names), with the same values as the old `floatingPl` / `tradingPl` (deprecated, see below).
- **DEBUG log of REST requests and responses (masked)**: with `logLevel: 'debug'` every REST call prints one request line and one response line
  through the SDK logger (method, path, query, headers, body, status, `ms`, size, and the server's request / trace id when it is a plain id).
  At any other level (default `INFO`) nothing extra is printed and no masking work is done. Headers are shown by allowlist (others show their
  name only; `Authorization` is `Bearer [redacted]`); passwords, API keys and secrets, tokens, OTP / PIN, signatures, cookies, customer
  identity fields, `clientId`, `deviceId` and `username` are replaced by `[redacted]`; account numbers keep the last 3 characters (`***789`);
  bodies of `/api/v3/auth/` calls are `[redacted: auth body]`; `code` is hidden only in the request body of `/api/v3/trading/` calls.
  Each field is cut to 4096 bytes after masking (`[truncated N bytes]`), a body above 4 MiB is skipped, and masking is capped at 250 ms
  per line. It fails closed: a field that cannot be masked, or JSON that does not parse and holds a sensitive word, shows
  `[redacted: unable to log body]`. An OHLC file download prints one pair of lines per request, tagged `[seg i/N]`, `[file k/M]` and `try=k`;
  the listing step is masked in full (`dataLink` is always `[redacted]`) and the download step shows metadata only (no link, headers, body or file name).
  **DEBUG logs contain business data such as order contents and balances even though secrets are masked; do not enable DEBUG in production,
  and treat DEBUG logs as sensitive.** Masking is a safety net with known limits (deeply escaped JSON in a query or path, double-escaped keys,
  broken JSON syntax in a query, path or header, over-masking of prose such as `Bearer of good news`, free text `Token <v>`, `ApiKey <v>` or `Digest <v>` without `:` or `=` left unmasked, and the host and path of a URL echoed in text left visible); see AGENT.md section 2.3.

### Changed
- **DEFAULT CHANGE: REST GET requests are retried by default.** A GET is now retried up to 3 times (at most 4 calls) on HTTP 502 /
  503 / 504, on network-level connection errors (not TLS / certificate errors) and on request timeouts. The wait grows from 0.5 s with
  jitter, at most 5 s per retry and 15 s in total; a valid `Retry-After` on 502 / 503 / 504 is honoured up to 10 s (as a number of
  seconds, or an exact HTTP date such as `Sun, 06 Nov 1994 08:49:37 GMT`; any other form is ignored and the normal wait is used).
  There is no retry for POST, PUT, DELETE and PATCH (orders, transfers, authentication), for any 4xx, for 500, for 429 (which keeps
  its own wait) or for a call cancelled by the caller. Timeout retries of a GET now share this budget, so `maxRetries` (default 5)
  no longer lets a GET retry more than `maxGetRetries` times, which lowers the default number of GET timeout retries from 5 to 3,
  and one timeout wait is now capped at 5 s (it was 2, 4, 8, 16 and 32 s). `maxGetRetries: 0` turns off all GET retries, timeouts included.
  Each retry goes through the rate limiter, and a retry logs `GET retry n/N after HTTP 503: waiting X ms` at warning level. If your
  application needs a short total timeout, plan for up to 4 calls plus up to 15 s of waiting, or set `maxGetRetries: 0`.
  A non-GET request sent with an explicit `retry: true` (the SDK's own services do not use it) behaves as before: it replays timeouts only, with the old waits.
- **DEFAULT CHANGE (fail closed): Data API responses with an error `code`.** `getOhlc*`, `getSecuritiesSummary*`, `getMasterData*` and
  `getCorporateActions*` no longer treat a body whose `code` is not 200 or 204 (compared after trimming) as a valid result: they
  throw `APIError` even when `data` holds rows or is empty. For example `{"code":500}` without data used to return `[]` and now throws.
  The index and securities-by-board methods (`getIndexes*`, `getIndexSummary*`, `getBoardSummary*`, `getSecuritiesInfo*`) follow the same rule.
  Usually the transport already throws for such a body when it carries `msg` / `message`, so this mostly affects bodies without a message.
  `{}`, `{"data":null}`, `{"data":[...]}`, `{"code":200}`, `{"code":204}`, a bare HTTP 204 and objects with neither `code` nor `data` are unchanged (empty list or the rows).
- **DEFAULT CHANGE (no resend): trading WebSocket `signatureEncoding: 'auto'` signs hex and never re-sends a command.** `auto` (the
  default, name unchanged) now signs every command hex from the first frame. When the server refuses the signature (401006, 401008 or
  401013) the call fails at once with `TradingWSError` carrying the server's status and code, and no frame is sent again, for every
  command (`order.place`, `order.amend`, `order.cancel`, `order.batchNew`, `order.batchCancel`, `fco.place`, `fco.cancel`) and in every
  mode. Before, `auto` signed base64 first and, after such a refusal, sent the same command once more signed hex. `'base64'` and
  `'hex'` sign exactly as before and were never re-sent. The error message says how the command was signed and that it was not
  re-sent (never the signature or the key); the "refused with a base64 and a hex signature" message is gone. REST orders are
  unchanged: they are signed hex once and a 401 / 403 is never replayed.
- **Topic filter `a-b` is a list of symbols, not a range.** `trade.ACB-SSI-HPG@tick` subscribes to ACB, SSI and HPG. A list holds
  at most 100 distinct symbols, each 1 to 64 letters, digits or `_`, and every symbol counts as one of the server's 100 subscriptions per connection.
  A list cannot be used with the `@*` interval (use one index or board code, `trade.VN30@*`). For `order` and `portfolio` the filter is
  `*` or one account key and is never split on `-`. The SDK now accepts lists and `_`, and refuses before sending: a 101st symbol,
  a symbol longer than 64 characters, a character other than letter / digit / `_`, and a list with `@*`. A comma is still refused (pass
  each symbol to `buildTopics`). The error message of an invalid topic filter no longer repeats the filter.
- **Subscribe acknowledgements:** when the server answers a subscribe or unsubscribe with `ok` but refused part of it (`Invalid`,
  `Denied`, or `Rejected (subscription limit reached)`), the SDK logs one warning with the category and count only (no topic names,
  no server text); the category `Rejected (subscription limit reached)` is also recognised on error acks. No new event or callback.
- **`fco.list` takes dates only.** `getFcoByDate` (REST) and `listFco` (WebSocket) accept `YYYY/MM/DD`. A `fromDate` or `toDate` that
  carries a time (`2026/12/01 00:00:00`) now throws `ValidationError` before any request or frame is sent (the server answers 400213 anyway; the
  SDK does not cut the time silently). Leaving the date out means no filter; an empty string or `null` is still rejected. Creating an FCO still needs `YYYY/MM/DD HH:MM:SS`.
- **`queryOrderBook` (trading WebSocket): `fromDate` and `toDate` are required** (`YYYY/MM/DD`; wire `from` / `to`), like the server
  validator (400004 for a wrong format, 400009 when from > to). A missing, null, empty or blank value now throws `ValidationError`
  at once and no frame is sent. The signature is unchanged; `symbol`, `orderStatus`, `pageIndex`, `pageSize` stay optional. REST `getHistoricalOrders` already required both dates.
- `getIndexSummaryHistorical` and `getBoardSummaryHistorical` check `tradingDate` locally and throw `ValidationError` before any
  request when it is not a real date in `yyyy/MM/dd` form (the server answers 400213). For a value that is not a string the message
  names only its type (`got an object`, `got a number`). For a string it quotes the value you passed, cut to the first 32 UTF-16 code units
  (`...` added when longer) and with every code unit outside printable ASCII replaced by `?` (so an emoji, a surrogate pair, shows as `??`). Valid input is unchanged.
- The `has<Field>` flags of `EquityAccountBalance` are optional in the type, so object literals you build for this type keep
  compiling; the SDK still always sets them when it parses a response.
- **Hidden in `console.log` / default `util.inspect`:** `FCOInfo.clientId` and `FCOOrderUpdateMessage.username` (both read from the server's
  `username`) print as `[redacted]`. The value is still returned by `info.clientId`, `JSON.stringify`, `Object.keys` and spread, and a
  spread copy prints in full, so do not log them. `console.dir`, `console.table`, `util.inspect` with `customInspect: false` and the message of an `assert` failure (e.g. `assert.deepEqual`) still print the real value; only `console.log` and default `util.inspect` hide it. This only reduces accidental logging; it is not a protection.
- Reconnect: after a reconnect the SDK re-sends only what is still subscribed (an unsubscribe without topics clears that channel; names
  that differ only in letter case count as one; at most 100 topics are re-sent, the server's per-connection limit, with a warning when
  more were remembered). The replay-cap warning follows `logLevel` (silent at `error`); the default level is unchanged.
- Reconnect delay: the exponent is capped at 30, so the delay is no longer `NaN` or `Infinity` with `retryDelayMs: 0` or a very large attempt
  count. Delays for normal attempts are unchanged (1.5 s, 3 s, 6 s, 12 s, 24 s, then at most 45 s with the default base and jitter 0.5).
- A `{"data":[...]}` body (an object with a `data` array) from the index / securities-by-board methods now returns the rows instead of throwing `APIError("Unexpected response format")`.
- Comment / documentation fixes: the stream WebSocket does not enforce a frame size limit (the SDK splits requests under
  4000 bytes as a precaution); the server does not send `retryAfter`; a reconnect does not replay missed messages (SDK only
  re-subscribes your topics, and the trading WebSocket does not resume either, so fetch a snapshot over REST after `reconnected`).
  `OrderStatusMessage.errorCode` is always `""` (read the reason from `rejectReason` / `errorMessage`), and `OrderStatusMessage.message`
  is always `rejectReason`. `IntervalMessage.intervalTime` / `tradingTime` (wire `st` / `t`) are text `yyyy/MM/dd HH:mm:ss` with no time
  zone (the zone is not confirmed). `IntervalMessage.type` is always `trade`, index candles included.
- **Batch limits.** The SDK default `maxBatchOrders` is **20** (unchanged). The server code default (`OrderConfig.MaxBatchOrderCount`) is **50**,
  set per environment, and the production value is not confirmed. Set `maxBatchOrders` yourself if you need another size. Whether
  the SDK default should change is left to the person with authority and has not been decided.
- The old comment "the server has no `data/file` endpoint" was wrong: the server has `GET data/file` and `GET data/download`.
  The SDK now uses them for the OHLC file download (see Added).
- `OrderStatusMessage.notifyId` / `OrderMatchMessage.notifyId` are now `"0"` when the server sends 0 (they were `""`); null or missing is still `""`. For a boolean, `NaN`, `Infinity`, an object or an array, `notifyId` (order status, order match and portfolio) is `""`.
- `RestClient` is exported from the package entry and its second constructor argument is marked `@internal` (a hook for tests, such as
  sleep and jitter). It is not part of the stable API; do not use it in applications. The `.d.ts` still shows it because `stripInternal` is not set.
- **Security: errors from the OHLC file download are cleaned.** In the listing step (`GET data/file`) and the download step, the server's
  text is cleaned before it goes into an error: the message, `responseBody` and `cause` no longer contain `Bearer <value>`, `token=<value>`
  or a link that the server echoed back (the listing step drops `cause`). The class, code and status of the error are unchanged.
  `error.headers` of a listing-step error still holds the server's response headers as received, with the same patterns cleaned inside
  the values; a bare value in a header (no `Bearer ` or `token=` prefix) is not removed, so do not log or forward it. The download step keeps only a
  `retry-after` header.

### Fixed
- A `{"code":403}` refusal frame on the stream WebSocket was reported as a 401 `AuthenticationError`; it is now a `ForbiddenError` with status 403.
- The reconnect delay could be `NaN` / `Infinity` for `retryDelayMs: 0` or a huge attempt count (see Changed).
- The wait after a 429 refusal frame on the stream WebSocket is now clamped to [30 s, 3 min] (`WS_RATE_LIMIT_MAX_WAIT_MS = 180000`, next to
  `WS_RATE_LIMIT_BACKOFF_MS = 30000`). A `retryAfter` / `retry_after` that is negative, `NaN` or infinite counts as missing (30 s); a 429 with no
  `retryAfter` still waits 30 s; a huge finite value (such as `1e308`) gives 3 min. Before, a value above 180 s could leave the stream idle for
  up to about 24.8 days, and a value above about 24.8 days overflowed `setTimeout` and made the stream reconnect in a tight loop. The server does
  not send `retryAfter`; the keys are read only in case a gateway or a later server version adds them.
- The stream WebSocket's token-refresh timer now waits at most 24 h at a time (`WS_TOKEN_REFRESH_MAX_WAIT_MS = 86400000`, next to
  `WS_TOKEN_REFRESH_LEAD_MS`). When the refresh is further away, the SDK waits 24 h and works the wait out again on the same socket, without
  reconnecting or fetching a token. An expiry that is `NaN`, infinite, or too large to be finite in milliseconds counts as unknown (no proactive
  refresh, like 0). Before, an expiry more than about 24.8 days away (or infinite) overflowed `setTimeout` and made the stream reconnect and
  refresh the token in a tight loop. A normal expiry and one already past behave as before; `disconnect()` cancels the timer.
- The stream WebSocket no longer refreshes its token in a loop when the new token's expiry is still inside the refresh lead (an expiry
  already past, or less than `WS_TOKEN_REFRESH_LEAD_MS` away, right after a refresh). Two proactive refreshes are now at least
  `WS_TOKEN_REFRESH_MIN_INTERVAL_MS` (30 s) apart, measured on a monotonic clock; a refresh that comes sooner is delayed, not dropped.
  The first proactive refresh after `connect()` is not delayed, `disconnect()` cancels the delay, and a 401 / 403 / 429 refusal is
  handled as before. A normal expiry is unchanged.
- Index / securities-by-board methods: a bare HTTP 204 (the SDK sees `{}`), `{"data": null}` and `{"data": [...]}` give an empty list or the rows instead of
  `APIError("Unexpected response format")`; HTTP errors and bodies with an error `code` still throw.
- `Retry-After` given as a date is accepted only in the exact IMF-fixdate form (capitalised day and month names, weekday matching the date, a real
  calendar day); an invalid date or weekday is ignored and the normal wait is used (before, lower-case names like `sun, 03 mar ...` were accepted by `Date.parse`). Still capped at 10 s, ignored when in the past or more than one day ahead.

### Deprecated
- `PortfolioMessage.floatingPl` and `tradingPl`: use `floatingPL` and `tradingPL`; both stay and carry the same value (removal is for a major version).
- `SecuritiesInfo.index` and `SecuritiesSummary.ceiling` / `floor` / `refPrice` are marked `@deprecated`: the server does not send them, so
  they are always `undefined`. Use `iIndex` for the index code of a security and `getMasterData()` for ceiling, floor and reference price.

### Removed
- `MarketDataService.downloadOhlc1Minute(symbol)` and `downloadOhlc1Day(symbol)`. They were never implemented and always threw an
  error. They are gone, with no alias: code that still calls them now fails with "is not a function" (and a type error if you use
  TypeScript). Use `downloadOhlcByDate` / `downloadOhlcByRange` / `downloadOhlcByYear` (1m, 15m) or `downloadOhlcDailyHistory` (1d).

### Notes
- Version: `package.json` and `src/version.ts` are 3.4.2. Read the DEFAULT CHANGE items above before upgrading.
- The OHLC file download has not been verified against a live server. The Parquet schema (column names and types) is not
  described here: take it from the data provider.
- Upgrading, trading WebSocket signatures: with the default `signatureEncoding: 'auto'` a command is signed hex and is sent once. If you
  relied on the old fallback (base64 first, then one resend in hex), nothing is re-sent any more: a 401006 / 401008 / 401013 error now
  means that command was not executed and was not retried, so check `Config.privateKey` and send it again yourself if needed. If you set
  `signatureEncoding: 'base64'` explicitly, switch to `'auto'` or `'hex'` (the server verifies hex signatures).
- Statements about the server are taken from the FastConnect source code of version 3.4.2; they have not been confirmed against the deployed environment.
- `Retry-After` is read as a whole number of seconds or as an exact HTTP date; zero, negative, fractional, past, or more than one day ahead is ignored, and a valid value is capped at 10 s.

### Known limitations
- `notifyId` as a 64-bit integer above 2^53 loses precision: frames are decoded with `JSON.parse` before the model sees them. Only a `notifyId` that already arrives as text (or `bigint`) is kept exactly.
- Four pairs of error codes share one value, so an enum lookup by number returns the later name: 400104 (`OTP_SEND_FAILED` / `SYMBOL_REQUIRED`), 401105 (`INVALID_API_CREDENTIAL` / `TOKEN_WITHOUT_OTP`), 401114 (`PUSH_APPROVAL_PENDING` / `SMART_OTP_PENDING`), 401013 (`SIGNATURE_MISMATCH` / `SIGNATURE_INVALID`).
- `FCOCancelResponse.username` and `FCOInfo.clientId` are hidden only from `console.log` / default `util.inspect` (and `FCOCancelResponse.username` from enumeration); a
  spread copy, `JSON.stringify`, direct access, `console.dir`, `console.table`, `util.inspect` with `customInspect: false` and `assert` failure messages (e.g. `assert.deepEqual`) still show the value (`FCOInfo.clientId` is a normal property). Reducing accidental exposure only, not a security control.
- OHLC `volume` is read with an integer conversion, which cuts decimals; use `volumeRaw` for the exact text.
- `subscribeWithAck` limits: the trading WebSocket ack has no `id` and is matched only by method and channel, so after a timeout a late ack can be taken by the next subscribe on the same channel: wait and re-check the subscription state before subscribing again to that channel; a frame without `id` that carries `code` and `msg` is treated as a refusal, and its text is put into the error as the server sent it (the real server does not send an ack with `code`); the close reason (cleaned, at most 120 characters) can appear in a `WebSocketError` and in the log. These last two are recorded and not changed.
- A close code 1008 that arrives after a 403 refusal frame on the stream is not recorded in `lastCloseInfo` (the refusal is reported first); on the trading WebSocket it is recorded only if it arrives before the SDK notices the refusal. The error type is the same either way.
- `batch` size: SDK default 20 against server code default 50 (see Changed); not changed.
- The wait after an HTTP 429 is not interrupted by `signal`.

## 3.3.2 - 2026-10-20

### Added
- Corporate actions (`GET /api/v3/data/corporateActions`) as two `MarketDataService` methods: `getCorporateActions(symbol?, language = 'vn')` for today and
  `getCorporateActionsHistorical(from, to, symbol?, language = 'vn')` for a past range (the server allows at most 5 days per request).
  Both fetch every page and return `CorporateAction[]` (`symbol`, `eventTitle`, `exrightDate`, `recordDate`, `issueDate`, `exchange`, `ratio`, all
  strings as the server sends them). Checked on the client before any call: date format, `from <= to`, 5-day span, symbol, language.
  Covered by unit tests with a mocked HTTP adapter; the endpoint has not been run against the live server yet.

### Changed
- **BREAKING: Trading WebSocket is no longer experimental.** It is now part of the main public API and is exported from the package root.
  Old import: `@ssi.developer/ssi-sdk/experimental`. New import: `@ssi.developer/ssi-sdk`. The old `./experimental` sub-path was removed
  without an alias or deprecated re-export, so existing imports of it fail until you change them. Names, signatures, defaults (including
  `tradingWsDomain` / `tradingWsUrl`) and behaviour are unchanged, and `Trading`/`Stream` still never connect to it on their own.
  ```ts
  // before: import { asyncTradingWs } from '@ssi.developer/ssi-sdk/experimental';
  import { Auth, asyncTradingWs } from '@ssi.developer/ssi-sdk';
  const ws = await asyncTradingWs(auth);   // also exported: tradingWs, TradingWSClient, TradingWSService, TradingWSError
  ```

## 3.3.0 - 2026-10-08

### Security
- Secrets no longer reach logs, `toString()`, `JSON.stringify` or `util.inspect`: `Config`, `Token` and
  `OTPResponse` hide `apiSecret`, `privateKey`, tokens and `transactionId` (the request shapes are plain
  interfaces, so never log them yourself); the REST client logs only method and path; the WebSocket client no longer logs the
  `Authorization` header, raw frames or URL query strings; exception `responseBody` is masked
  (`redact` / `mask` are exported).
- `new Auth(config)` / `new Data(...)` etc. never mutate the caller's `Config`, and an unknown option throws
  `ConfigurationError` instead of being ignored.
- **Action for the owner:** an older version could write a Bearer token to the log from the WebSocket client;
  revoke/rotate any token that was logged.
- WebSocket URLs must be `wss://` (streaming and trading WS); a plain `ws://` is refused.

### Added
- Exceptions: `SmartOTPPendingError`, `SmartOTPRejectedError`, `ReauthenticationRequired`, `DuplicateRequestError`,
  `TradingWSError`; `RateLimitError` gained `statusCode`, `retryAfterMs`, `limit`, `remaining`, `reset`; `APIError`
  takes `headers`. Enum `ServerErrorCode` covers the auth/OTP/refresh/signature/trading/data-validator codes;
  any refresh-token-unusable code (401101-401104, 401106-401108) forces re-authentication.
- `OTPResponse` and `requestOtpTyped()` (`transactionId` exists only for Smart OTP). `Auth` has explicit
  `token`, `accessToken`, `isTokenExpired`, `hasRefreshToken`, `canRefresh`, `getToken()` and `setToken()`.
- `Config`: `tradingApiDomain` (`tradingApiUrl` getter; follows `apiUrl` while left at the default),
  `tradingWsDomain` (`tradingWsUrl` getter), `userAgent`, `autoReconnect`, `otpPollIntervalMs`, `otpPollMaxWaitMs`,
  `maxBatchOrders` (default **20**), `toOptions()`. `apiUrl`, `streamingUrl`, `tradingApiDomain` and
  `tradingWsDomain` fall back to their defaults when missing or blank.
- Market data: `iterOhlc()` (async generator) / `getOhlcAll()`; `securitiesSummary` and `masterdata` follow
  `pagesCount`; foreign-trade fields on `MarketIndexSummary`; `stockType` on `SecuritiesInfo`; optional
  `ceiling`/`floor`/`refPrice` on `SecuritiesSummary`; `ALLOWED_TIMEFRAMES`.
- Trading: `placeBatchOrders()` / `cancelBatchOrders()` (`POST`/`DELETE /order/batch`, up to
  `Config.maxBatchOrders`, signed over the whole body); optional `clientRequestId` (idempotency key) on every
  `place*` method; `getFcoStatusHistory()`; optional OTP `code` on FCO place/cancel; `OrderStatus` lists every
  status the server emits; `sign()` verifies its result.
- REST client follows the server's rate-limit headers: `X-RateLimit-Limit` caps the request rate (never above
  `rateLimitPerSecond`), `X-RateLimit-Remaining: 0` rests one second, and a `429` on a `GET` is waited out
  (`Retry-After`, else 1s doubling; at most 3 retries, never over 30s) before `RateLimitError`. Orders and any
  `POST`/`PUT`/`DELETE` are never replayed. Last numbers: `restClient.rateLimit`.
- Streaming: supervised connection (reconnect with capped exponential backoff and jitter, a fresh token on every
  connect, proactive reconnect before the token expires, `{"code","msg"}` refusal frames honoured: 401/403
  refresh once, 429 waits at least 30 s), automatic resubscribe, requests split into frames under 4096 bytes.
  `isConnected`, `reconnectCount`, `lastError`, `onConnection` (`ConnectionEvent`).
- Streaming: typed callbacks `onMarketFlag`, `onOrder`, `onOrderMatch`, `onPortfolio`, `onIndexSummary`
  (alongside `onData`/`onTrading`, which still receive everything); `listSubscription()`, `subscribeMarket()`,
  `subscribeIndexTrade()`, `subscribeIndexSummary()`, `unsubscribeOrderStatus()`, `unsubscribePortfolio()`,
  `unsubscribeAll()`; clearer aliases (`subscribeTrades`, `subscribeQuotes`, `subscribeOrders`,
  `subscribeIndexTicks`, `subscribeMasterData`, `subscribeSessionFlag`, ...); `OrderMatchMessage`,
  `MarketDataMessage`, `IndexTickMessage`, `IndexSummaryMessage`; validated topic builder
  (`buildTopic`, `buildTopics`, `TOPIC_TYPES`, `STREAM_INTERVALS`). Topic codes are upper-cased (accounts are not).
- EXPERIMENTAL trading WebSocket, import from `@ssi.developer/ssi-sdk/experimental` (`asyncTradingWs` /
  `tradingWs`, `TradingWSClient`, `TradingWSService`, `TradingWSError`): signed order/FCO commands over
  `Config.tradingWsUrl`. Not exported from the main entry and not used by `Trading`/`Stream`. Signature
  encoding defaults to `"auto"` (base64 first, one retry in hex if the signature is refused with
  401006/401008/401013; superseded in 3.4.2: `auto` signs hex and never re-sends, see 3.4.2 above). A command that times out is never retried. `subscribeOrderEvents(accountNo)` needs one
  explicit account.
- Tests: `npm test` runs a `node:test` suite (62 tests) over config redaction, validators, token expiry,
  dispatch/reconnect helpers, the supervised WebSocket client with a fake socket, the trading WS client, parity
  fixes and `PriceLike` money input.

### Changed
- **BREAKING** All streaming `subscribe*` / `unsubscribe*` methods and `disconnect()` return a `Promise`
  (they used to return `void` and fire the send in the background). `await` them to surface validation and
  send errors; un-awaited calls now produce an unhandled rejection on failure.
- **BREAKING** All durations are milliseconds and carry an `Ms` suffix. There is no alias: an old `Config` option
  throws `ConfigurationError` ("Unknown Config option(s)") and an old field or option name is a compile error.
  | Old | New |
  | --- | --- |
  | `Config.timeout` | `Config.timeoutMs` |
  | `Config.retryDelay` | `Config.retryDelayMs` |
  | `Config.otpPollInterval` | `Config.otpPollIntervalMs` |
  | `Config.otpPollMaxWait` | `Config.otpPollMaxWaitMs` |
  | `RateLimitError.retryAfter` (seconds) | `RateLimitError.retryAfterMs` (milliseconds, `Retry-After` x 1000) |
  | trading WS option `requestTimeout` | `requestTimeoutMs` |
  | trading WS option `handshakeGrace` | `handshakeGraceMs` |
  | trading WS option `maxRateLimitWait` | `maxRateLimitWaitMs` |
  | trading WS option `pingInterval` | `pingIntervalMs` |
  Multiply any value you used for the old seconds-based fields by 1000.
- **BREAKING** Only `GET` is retried on timeout. `POST`/`PUT`/`DELETE` (auth, OTP, orders, FCO) are sent once.
- **BREAKING** `APIError.code` is the server's error code when the body has one (HTTP status stays in
  `statusCode`). HTTP 200 carrying `code` other than 200/204 raises `APIError`; the empty-result marker
  `{"code": 204}` yields empty results.
- **BREAKING** `ensureAuthenticated` treats a token with unknown expiry as expired, expires tokens 30 s early,
  and throws `ReauthenticationRequired` when the session cannot be refreshed. Concurrent refreshes make one call.
- **BREAKING** `AuthenticationError` (and its subclasses `SmartOTPPendingError`, `SmartOTPRejectedError`,
  `ReauthenticationRequired`) now extends `SSIError` directly, as a sibling of `APIError`. Code that relied on
  `catch (e) { if (e instanceof APIError) ... }` no longer catches auth failures: check `AuthenticationError` too, or
  catch `SSIError`. The constructor arguments did not change.
- **BREAKING** Only a timeout is retried on a `GET` (`retryAsync` / `isTimeoutError`); a connection reset or other
  network error is no longer retried.
- A forced `refresh()` that finds the token already renewed by a concurrent caller reuses it instead of calling the
  server again (single-flight; `ensureAuthenticated` skips a token that is fresh again).
- `parseDate` reads `a/b/YYYY HH:MM:SS` as dd/MM/YYYY; a date-only `a/b/YYYY` stays MM/DD/YYYY first, then dd/MM/YYYY.
- FCO: `fcoOrderBook` over the trading WS sends `pageIndex=1`, `pageSize=10`; `fco/cancel` sends `userAgent` only when
  `Config.userAgent` is set; an FCO price word (`ATO`/`ATC`/`MTL`/`MP`/`MOK`/`MAK`, any case, trimmed) has no slip.
- `asyncTradingWs(auth, options)` fills `requestTimeoutMs` and `userAgent` from `Config` when the option is missing or
  `undefined`.
- **BREAKING** Money and price input is `PriceLike` (`number | string`) everywhere: `place*`, `modifyOrder*`,
  `getMaxBuySell`, batch items, FCO prices, trigger prices (`stopPrice`, `activePrice`, `trailingAmount`,
  `tpActivePrice`, `slActivePrice`), slips and the trading WS. A string must be a plain decimal (`"25000.50"`): `NaN`,
  `Infinity`, empty text, an exponent (`"1e3"`) and a thousands separator (`"25,000"`) throw `ValidationError`
  before anything is sent. The `"25,000.50"` and `"1e-7"` strings that `formatPrice` used to accept are now refused.
  Order and FCO price text is sent as the caller wrote it (never rounded through a float; a `number` is expanded to
  plain digits); trigger fields and slips stay JSON numbers on the wire as in Python, and a string that a JS number
  cannot hold exactly (e.g. `"9007199254740993"`) is refused instead of rounded. FCO price strings that are neither a
  market word, `LO`/`PLO`, nor a plain decimal are refused. Response models still return money as `number` (changing
  them would break every consumer; the JSON the server sends is parsed as numbers anyway).
- **BREAKING** `Account.accountType` is `undefined` when the server omits it and the raw string for an unknown type.
- **BREAKING** `requireNonEmpty` treats `0`/`false` as present (still rejects null, blank strings, empty collections).
- **BREAKING** Streaming `onResponse` callbacks receive acks and no longer replace the
  `onData`/`onTrading`/`onHeartbeat` handler; interval topics accept only `tick`/`1m`/`5m`; topics are validated
  before sending; `OrderStatusMessage.price` is a number, or `ATO`/`ATC`/`MP` for market-priced orders, and `modifyTime` is `modifiedTime`.
- **BREAKING** `Order.osQuantity` is `undefined` (the server never sends it); `filledQuantity` and `cancelQuantity`
  read `filledQty`/`cancelQty`.
- Prices are sent as plain decimal strings (no exponent notation); `quantity` must be a positive integer; a limit
  order without a price is rejected. Market-priced helpers (ATO/ATC/MTL) keep sending `"0"`.
- Every order/FCO sends this machine's real device id (`getDeviceId()`); no placeholder MAC.
- FCO: dates must be `YYYY/MM/DD HH:MM:SS`, `from <= to`, window at most 31 days; `fco/cancel` sends `deviceId`;
  operators `0..4` in responses are parsed; response models tolerate unknown enum values.
- `maxBuySell` reads `purchasingPower`; balance reads `advancedCashT0/T1`, `withdrawableSSI/VSDC`; PPMMR accepts the
  server's key casing; positions send `querySummary` explicitly.
- Numeric parsing accepts `"1234.0"` and `"2,493,089"` and rejects inf/nan.
- OHLC methods complete a date-only `from`/`to` to `00:00:00` / `23:59:59` (the server answers 400213 otherwise);
  `page`/`size` < 1 are refused locally.
- The build now emits two entry points (`.` and `./experimental`).

### Deprecated
- `MaxBuySellResponse.purchasePower` -> `purchasingPower`; `DerivativeAccountBalance.cashWithdrawableSsi/Vsdc` ->
  `withdrawableSsi/Vsdc`; `OrderStatusMessage.modifyTime` -> `modifiedTime`;
  `PortfolioMessage.totalAsset/cashBalance/stockValue` (the server never sends them).
- Kept as aliases of renamed members: `buildGtdPayload` / `buildStopPayload` / `buildTrailingStopPayload` /
  `buildOcoPayload` / `buildBullBearPayload` (-> `gtdToPayload`, ...), `mapFco*` (-> `fco*FromDict`),
  `modifyOrderPriceById` / `modifyOrderQuantityById` (-> `...ByOrderId`), `subscribeFcoOrderStatus`
  (-> `subscribeOrderStatus`; FCO updates arrive on the same `order.<account>` topic).
- `getOhlc1WeekHistorical` / `getOhlc1MonthHistorical` now throw `ValidationError`: the server rejects those
  timeframes (400210).

### Fixed
- `EquityPosition` now carries `t1BuyQuantity` / `t2BuyQuantity` (the server's `t1BuyQuantity` / `t2BuyQuantity`,
  added to REST and trading-WS `position` next to `t1SellQuantity` / `t2SellQuantity`); they were silently dropped.
- `subscribeBoard`/`subscribeIndex` (and their `unsubscribe*`) now send `trade.<code>@*`, `quote.<code>@*` and
  `room.<code>@*`. By the server's routing (`ConnectionManager.IsBasketIndexPattern`/`IsExchangePattern`) a basket
  index or exchange is only fanned out to its symbols with the `@*` interval; the bare `trade.VN30`/`trade.HOSE`
  was acked "ok" but never matched a tick. The topic builder accepts `@*` (`STREAM_INTERVAL_ALL`) for `trade`/`quote`/
  `room`/`put`/`oddlot` with one concrete code. Based on reading the server code (its public docs still show the bare
  form); not yet confirmed against a live server.
- A comma list in one topic (`VNM,FPT`) is rejected with `ValidationError`: the server never splits on commas, so it
  was acked "ok" and matched nothing. Pass a list of filters instead (one topic each).
- The token refresh request now carries the `Authorization` header like every other request, matching the Python
  SDK (it was stripped for `/api/v3/auth/refresh`). The header is only removed by `clearAuthHeader()` after a
  reauth error. A bare JSON array response is returned as is (no `{data: [...]}` wrapping), as in Python.
- `market.FLAG` (tail upper-cased) was not recognised as the session flag; topic types match without regard to case.
- `trade.index.<code>` ticks are `IndexTickMessage`, not a symbol `TradeMessage`.
- `ping(onResponse, intervalMs)` loop now stops on `disconnect()`.
- `sign()` throws `ValidationError` (no key material in the message) for a missing or malformed `privateKey`.
- A WebSocket frame that is not a JSON object no longer breaks the receive loop; a failing user handler is logged
  with a masked message; a server refusal of a subscription is logged by category only.
- Smart OTP polling no longer treats a malformed token response as "pending".
- `TradingWSService` methods are all `async`, so validation errors reject the returned promise instead of
  throwing synchronously.

### Not ported from Python (by design or platform)
- Python's sync/async class pairs (`AsyncAuth`, `AsyncData`, ...), `Decimal`, and the `Config.deviceId`
  removal: Node has one promise-based API and keeps money as decimal strings; `Config` never had a `deviceId`.
- `Config.proxy` is not applied to WebSockets: the `ws` library has no built-in proxy support. Pass an
  `agent` through the experimental client options if you need one.
- `placeFco` of the experimental trading WS takes `{ kind, params }` (`'gtd' | 'stop' | 'trailingStop' | 'oco' |
  'bullBear'`) because the TypeScript params interfaces cannot be told apart at runtime (Python dispatches on the class).
- `getOpenDerivativePositions` / `getClosedDerivativePositions` return `[]` where Python raises when the server omits the list.
- Bulk OHLC download (`downloadOhlc*`: the server has no `data/file` endpoint yet) and `fcoEvent` streaming. (Superseded in 3.4.2: the server does have `GET data/file` and `GET data/download`, and the SDK now has four file-download methods, `downloadOhlcByDate`, `downloadOhlcByRange`, `downloadOhlcByYear` and `downloadOhlcDailyHistory`; the old `downloadOhlc1Minute` / `downloadOhlc1Day` are removed, with no alias; `StreamingType.FCO_ORDER` (`fcoEvent`) exists. See 3.4.2 above.)
