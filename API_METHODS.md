# API_METHODS.md - every public method

> Written by hand from `src/` for 3.4.2 (the Python SDK generates its list; keep this file in step when a method is added or renamed).
> Narrative guides: `README.md` (usage), `AGENT.md` (cheat sheet), `CHANGELOG.md`.

Clients: `Auth`, `Data`, `Trading`, `Stream` (see `src/client.ts`). Every method that talks to the network returns a `Promise`.
Timeouts and delays are in **milliseconds**. Prices and money inputs (order, modify, max buy/sell, batch items, FCO prices, trigger prices, trailing amounts, slips, trading WS) are `PriceLike` (`number | string`). A string must be a plain decimal such as `"25000.50"`; `NaN`, `Infinity`, empty text, an exponent (`"1e3"`) or a thousands separator throws `ValidationError`. Order and FCO price text is sent as written; trigger fields and slips are sent as JSON numbers and a string a JS number cannot hold exactly is refused. Responses return money as `number`. `AuthenticationError` (with `SmartOTPPendingError`, `SmartOTPRejectedError`, `ReauthenticationRequired` and `ForbiddenError`) is a sibling of `APIError` under `SSIError`. `ForbiddenError` is thrown for HTTP 403 and for a `{"code":403}` refusal on the stream WebSocket; the trading WebSocket keeps `TradingWSError` (status 403).

## Authentication

Reach it through `auth.tokenManager` (also delegated onto `auth`).

| Method | Arguments | What it does |
|---|---|---|
| `authenticate` | `(otp?: string, transactionId?: string) => Promise<Token>` | Get an access token with consumer credentials plus OTP (or a Smart OTP `transactionId`). |
| `ensureAuthenticated` | `(otp?, transactionId?, pollIntervalMs?, pollMaxRetries?) => Promise<string>` | Return a valid access token: reuse, refresh or authenticate; polls Smart OTP approval. |
| `refresh` | `() => Promise<Token>` | New access token from the refresh token (one server call for concurrent callers). |
| `requestOtp` | `() => Promise<Record<string, unknown>>` | Ask for an OTP (normal) or push an approval (Smart OTP). |
| `requestOtpTyped` | `() => Promise<OTPResponse>` | Same, typed. |
| `getToken` / `setToken` | `() => Token \| null` / `(Token \| TokenInit) => void` | Read or set the stored token. |

Getters on `auth`: `token`, `accessToken`, `isTokenExpired`, `hasRefreshToken`, `canRefresh`; `auth.config`, `auth.restClient`.

## Market data

Reach it through `data.marketData`.

| Method | Arguments | What it does |
|---|---|---|
| `getOhlc1Minute` / `3Minute` / `5Minute` / `15Minute` / `1Hour` | `(symbol)` | OHLC bars for the latest trading day. |
| `getOhlc{1Minute,3Minute,5Minute,15Minute,1Hour,1Day}Historical` | `(symbol, from, to, page = 1, size = 1000)` | OHLC bars between two dates (date-only values are completed to the day). |
| `getOhlc1WeekHistorical` / `getOhlc1MonthHistorical` | `(symbol, from, to, page?, size?)` | Deprecated: throw `ValidationError` (the server does not serve them). |
| `iterOhlc` | `(symbol, timeframe, from?, to?, size = 1000) => AsyncGenerator<OHLCData>` | Iterate every bar in a range, page after page. |
| `getOhlcAll` | `(symbol, timeframe, from?, to?, size = 1000, ascending = false) => Promise<OHLCData[]>` | Every bar in a range across all pages. |
| `downloadOhlc1Minute` / `downloadOhlc1Day` | `(symbol)` | Not implemented; always throws. The server has `GET data/file` and `GET data/download`, but this SDK does not support them yet. |
| `getIndexes` | `() => MarketIndexes[]` | All market indexes. |
| `getIndexesByBoard` | `(board)` | Indexes of one board. |
| `getIndexSummary` / `getIndexSummaryHistorical` | `(index)` / `(index, tradingDate)` | Summary of an index (latest / one date). |
| `getBoardSummary` / `getBoardSummaryHistorical` | `(board)` / `(board, tradingDate)` | Summary of a board (latest / one date). |
| `getSecuritiesInfo` | `(symbol) => SecuritiesInfo \| undefined` | Info record of one security. |
| `getSecuritiesInfoByIndex` / `getSecuritiesInfoByBoard` | `(index)` / `(board)` | Info records of an index or board. |
| `getSecuritiesSummary` / `getSecuritiesSummaryHistorical` | `(symbol)` / `(symbol, from, to)` | Securities summary (today / date range). |
| `getSecuritiesSummaryByIndex` / `...ByIndexHistorical` | `(index)` / `(index, from, to)` | Summary of an index's members. |
| `getMasterData` / `getMasterDataHistorical` | `()` / `(from, to)` | Ceiling, floor and reference prices. |
| `getCorporateActions` | `(symbol?: string, language = 'vn') => CorporateAction[]` | Today's corporate actions (dividends, bonus shares, rights issues, ...). |
| `getCorporateActionsHistorical` | `(from: string, to: string, symbol?: string, language = 'vn') => CorporateAction[]` | Corporate actions in a past date range (at most 5 days). |

Notes (3.4.2):
- A response body whose `code` is not 200 or 204 (compared trimmed) throws `APIError`, even when `data` holds rows or is empty (`getOhlc*`, `getSecuritiesSummary*`, `getMasterData*`, `getCorporateActions*`, and the index / securities-by-board methods). `{}`, `{"data":null}`, a bare HTTP 204 and `{"code":204}` stay an empty list.
- `getIndexSummaryHistorical` / `getBoardSummaryHistorical`: `tradingDate` must be a real date in `yyyy/MM/dd` form, else `ValidationError` before any request.
- `OHLCData`, `MarketIndexSummary`, `SecuritiesSummary` and `SecuritiesInfo` have 41 optional text fields `<field>Raw` (for example `openPriceRaw`, `volumeRaw`, `iNavRaw`): the value as the server sent it, `""` when missing. The `number` fields are unchanged and approximate; OHLC `volume` is read with an integer conversion that cuts decimals, so use `volumeRaw` for the exact text.
- Deprecated, always `undefined` (the server does not send them): `SecuritiesInfo.index`, `SecuritiesSummary.ceiling` / `floor` / `refPrice`. Use `iIndex` and `getMasterData()`.

## Account

Reach it through `trading.account`.

| Method | Arguments | What it does |
|---|---|---|
| `getAccountInfo` | `() => Promise<Account[]>` | Accessible trading accounts. |

## Portfolio

Reach it through `trading.portfolio`. All take `accountNo`.

| Method | Arguments | What it does |
|---|---|---|
| `getEquityBalance` / `getDerivativeBalance` | `(accountNo)` | Account balance. `EquityAccountBalance` has flags `hasInterestLoan`, `hasOverdueFeeLoan`, `hasAdvanceCashT0`, `hasAdvanceCashT1`, `hasDividend` (optional in the type, always set by the SDK): `true` only when that response carried a number. The server currently sends the five matching values as `null` for equity accounts, which read `0`. |
| `getEquityPositions` | `(accountNo, options?: { querySummary?: boolean })` | Equity holdings. `querySummary` defaults to `true`; a non-boolean throws `ValidationError`; sent to the server as is. |
| `getDerivativePositions` / `getOpenDerivativePositions` / `getClosedDerivativePositions` | `(accountNo, options?: { querySummary?: boolean })` | Derivative positions (all / open / closed). |
| `getEquityPpmmr` / `getDerivativePpmmr` | `(accountNo)` | Purchasing power and margin ratio. |
| `getTodayOrders` | `(accountNo, options?: { symbol?, orderStatus? }) => Order[]` | Today's orders. Empty / blank options are not sent; a non-string throws `ValidationError`; values go to the server as given. |
| `getHistoricalOrders` | `(accountNo, fromDate, toDate, options?: { symbol?, orderStatus? }) => Order[]` | Orders in a date range (both dates required). |

## Trading (orders, FCO, batch)

Reach it through `trading.trading`. Order methods are never retried; pass `clientRequestId` as an idempotency key.

| Method | Arguments | What it does |
|---|---|---|
| `placeOrder` | `(accountNo, symbol, side, quantity, price, orderType, clientRequestId?)` | Place an order of any type. |
| `placeLimitOrder` | `(accountNo, symbol, side, quantity, price, clientRequestId?)` | LO order. |
| `placeMarketOrder` / `placeAtoOrder` / `placeAtcOrder` | `(accountNo, symbol, side, quantity, clientRequestId?)` | MTL / ATO / ATC order. |
| `modifyOrderPrice` / `modifyOrderPriceByOrderId` | `(accountNo, clientRequestId \| orderId, price)` | Change an order's price. |
| `modifyOrderQuantity` / `modifyOrderQuantityByOrderId` | `(accountNo, clientRequestId \| orderId, quantity)` | Change an order's quantity. |
| `modifyOrderPriceById` / `modifyOrderQuantityById` | same as `...ByOrderId` | Deprecated aliases. |
| `cancelOrder` / `cancelOrderById` | `(accountNo, clientRequestId)` / `(accountNo, orderId)` | Cancel an order. |
| `placeBatchOrders` / `cancelBatchOrders` | `(orders)` | Batch place / cancel in one signed request (up to `Config.maxBatchOrders`: SDK default 20; the server code default is 50, set per environment, production value not confirmed). |
| `getMaxBuySell` / `getMaxBuySellAtMarketPrice` | `(accountNo, symbol, price)` / `(accountNo, symbol)` | Maximum buy/sell quantity. |
| `placeFcoGtd` | `(accountNo, symbol, side, quantity, price, priceSlip, fromDate, toDate, code?)` | GTD conditional order. |
| `placeFcoStop` | `(accountNo, symbol, side, quantity, stopPrice, operator, fromDate, toDate, code?)` | Stop order. |
| `placeFcoStopLimit` | `(..., price, priceSlip, stopPrice, operator, fromDate, toDate, code?)` | Stop-limit order. |
| `placeFcoTrailingStop` | `(..., activePrice, trailingAmount, fromDate, toDate, code?)` | Trailing stop. |
| `placeFcoTrailingStopLimit` | `(..., activePrice, trailingAmount, priceSlip, fromDate, toDate, code?)` | Trailing stop-limit. |
| `placeFcoOco` | `(..., tpActivePrice, slActivePrice, tpPrice, slPrice, tpSlip, slSlip, fromDate, toDate, code?)` | One-cancels-the-other. |
| `placeFcoBullBear` | `(..., price, priceSlip, tpActivePrice, slActivePrice, tpPrice, slPrice, tpSlip, slSlip, fromDate, toDate, code?)` | Bull-bear order. |
| `cancelFco` | `(fcoId, code?)` | Cancel a conditional order. |
| `getFcoByAccountNo` / `getFcoBySymbol` | `(accountNo[, symbol], pageIndex?, pageSize?)` | List conditional orders. |
| `getFcoByStatus` | `(accountNo, processStatus \| processStatus[], pageIndex?, pageSize?)` | Filter by status. |
| `getFcoByDate` | `(accountNo, fromDate, toDate, pageIndex?, pageSize?)` | Filter by date. Dates only, `YYYY/MM/DD`: a value with a time throws `ValidationError` before any request (creating an FCO still needs `YYYY/MM/DD HH:MM:SS`). |
| `getFcoById` | `(accountNo, fcoId) => FCOInfo \| undefined` | One conditional order. |
| `getFcoOrderBook` | `(fcoId, pageIndex?, pageSize?)` | Execution log of a conditional order. |
| `getFcoStatusHistory` | `(fcoId) => FCOStatusHistoryItem[]` | Status transitions of a conditional order. |

## Streaming

Reach it through `stream.streaming`. Every `subscribe*` / `unsubscribe*` / `disconnect` returns a `Promise<void>`: `await` it.

| Method | Arguments | What it does |
|---|---|---|
| `connect` / `disconnect` | `()` | Open / close the WebSocket (disconnect also stops the ping loop). |
| `wait` | `(timeoutMs?)` | Resolve when the connection ends for good or the timeout passes. |
| `ping` | `(onResponse?, intervalMs?)` | One ping, or a background loop when `intervalMs` is given. |
| `listSubscription` | `(timeoutMs = 5000) => { trading, data }` | Topics this connection is subscribed to. |
| `subscribeSymbol` / `unsubscribeSymbol` | `(symbols[, onResponse])` | Trade + quote + foreign room. |
| `subscribeSymbolTrade` / `Quote` / `Room` / `PutThrough` / `OddLot` | `(symbols, onResponse?)` | One channel per symbol. `unsubscribe...` takes `(symbols)`. |
| `subscribeSymbolOhlcv` / `unsubscribeSymbolOhlcv` | `(symbols, interval[, onResponse])` | Candles; `interval` is `tick`, `1m` or `5m`. |
| `subscribeBoard` / `subscribeIndex` | `(boards \| indices, onResponse?)` | Trade, quote and room of a board / index, sent as `<type>.<code>@*` (the server only fans out with `@*`); `unsubscribe...` takes the list. |

A topic filter `a-b` is a LIST of symbols joined by `-`, not an alphabetical range: `trade.ACB-SSI-HPG@tick` is ACB, SSI and HPG. At most 100 distinct symbols per list, each 1 to 64 letters, digits or `_`; each counts toward the server's 100 subscriptions per connection. A list cannot go with the `@*` interval (use one index or board code). For `order` / `portfolio` the filter is `*` or one account key and is never split on `-`. The SDK rejects before sending: a 101st symbol, a symbol over 64 characters, a character other than letter / digit / `_`, a list with `@*`; a comma is still refused (pass each symbol to `buildTopics`). Errors for an invalid filter do not repeat it. After a reconnect the SDK re-sends only what is still subscribed (at most 100 topics); missed messages are not replayed.

| `subscribeIndexTrade` / `unsubscribeIndexTrade` | `(indices, interval?, onResponse?)` | Ticks of the index itself (`trade.index.<code>`). |
| `subscribeIndexSummary` / `unsubscribeIndexSummary` | `(indices[, onResponse])` | `indexsummary.<code>`. |
| `subscribeMarket` / `unsubscribeMarket` | `(symbols[, onResponse])` | Master data (ceiling, floor, reference). |
| `subscribeMarketFlag` / `unsubscribeMarketFlag` | `([onResponse])` | Session flags (ATO, LO, ATC, ...). |
| `subscribeOrderStatus` / `unsubscribeOrderStatus` | `(accountNo = '*'[, onResponse])` | `order.<account>` events. |
| `subscribePortfolio` / `unsubscribePortfolio` | `(accountNo = '*'[, onResponse])` | `portfolio.<account>` events. |
| `unsubscribeAll` | `() => { trading, data }` | Drop everything this connection subscribed to. |

Aliases (same methods): `subscribeTrades`, `subscribeQuotes`, `subscribeForeignRoom`, `subscribePutThrough`, `subscribeOddLot`,
`subscribeCandles`, `subscribeExchangeTrades` (= `subscribeBoard`), `subscribeIndexConstituents` (= `subscribeIndex`),
`subscribeIndexTicks`, `subscribeMasterData`, `subscribeSessionFlag`, `subscribeOrders`, `subscribePositions`, and their `unsubscribe...`
twins. Deprecated: `subscribeFcoOrderStatus` (= `subscribeOrderStatus`).

Callbacks and state (assign a function to `on*`):

| Name | What it is |
|---|---|
| `onData` / `onTrading` / `onHeartbeat` | Every data / trading / heartbeat message. |
| `onMarketFlag`, `onIndexSummary`, `onOrder`, `onOrderMatch`, `onPortfolio` | Typed callbacks for one message kind. |
| `onConnection` | `ConnectionEvent`: connected / reconnected / disconnected / failed. |
| `onClose` | `(info: CloseInfo) => void`, `CloseInfo { code, reason }`. Called once when the server ends the connection (code 1006 when the socket drops without a close frame). Not called for a close you start yourself, and not called when the server refuses the connection during the handshake (HTTP 403 or close 1008 as the refusal): then you get `AuthenticationError`, `ForbiddenError` or `TradingWSError`. `reason` is short informational text (cleaned, at most 120 characters / 123 bytes); do not parse it. A throwing callback is caught. |
| `lastCloseInfo` | `CloseInfo \| null`: the last close (`null` before the first); kept across auto-reconnect. |
| `isConnected`, `reconnectCount`, `lastError` | Connection state. |

## Trading WebSocket

`import { asyncTradingWs } from '@ssi.developer/ssi-sdk'`; `const ws = await asyncTradingWs(auth)`.
`Trading` and `Stream` never connect to it. Commands are never retried; order methods return the `PD` ack and the outcome comes on the order events.
Signed commands (`order.place/amend/cancel/batchNew/batchCancel`, `fco.place/cancel`) use the client option `signatureEncoding`: `'auto'` (default) signs hex, `'base64'` / `'hex'` force one. In every mode a refused signature (401006/401008/401013) throws `TradingWSError` at once with the server's status and code, and the command is not re-sent.

| Method | Arguments | What it does |
|---|---|---|
| `placeOrder` | `(accountNo, symbol, side, quantity, price, orderType, clientRequestId?)` | `order.place`. |
| `amendOrder` | `(accountNo, price?, quantity?, orderId?, clientRequestId?)` | `order.amend` (price or quantity, not both). |
| `cancelOrder` | `(accountNo, orderId?, clientRequestId?)` | `order.cancel` (exactly one id). |
| `batchNewOrders` / `batchCancelOrders` | `(orders)` | `order.batchNew` / `order.batchCancel`, atomic. Return the raw `TradingWSResponse`. |
| `placeBatchOrders` / `cancelBatchOrders` | `(orders) => Promise<BatchOrderResponse>` | The same commands with a typed `{ batchRequestId, results[] }`. `results[].success` is `true` only for the JSON boolean `true`; an unexpected `result` gives an empty `results`. `success: true` only means the server accepted the order: the final state arrives in order events. (REST `Trading.placeBatchOrders` still reads `success` with `Boolean(...)`.) |
| `placeFco` | `({ kind: 'gtd' \| 'stop' \| 'trailingStop' \| 'oco' \| 'bullBear', params })` | `fco.place`. |
| `cancelFco` | `(fcoId, code?)` | `fco.cancel`. |
| `listFco` | `(accountNo, { fcoId?, type?, processStatus?, symbol?, side?, fromDate?, toDate?, pageIndex?, pageSize? })` | `fco.list` (one status only). `fromDate` / `toDate` are `YYYY/MM/DD` only; a value with a time rejects with `ValidationError` before the frame is sent. |
| `fcoOrderBook` | `(fcoId, pageIndex?, pageSize?)` | `fco.orderbook`. `undefined` or `null` uses the defaults (pageIndex 1, pageSize 10); any other value that is not an integer >= 1 throws `ValidationError`; no upper bound in the SDK. |
| `fcoStatusHistory` | `(fcoId)` | `fco.statusHistory`. |
| `queryPosition` | `(accountNo, querySummary = true)` | `query.position`. |
| `queryMaxBuySell` | `(accountNo, symbol, price?)` | `query.maxBuySell` (price as a JSON number). |
| `queryAccountBalance` / `queryPpmmrAccount` | `(accountNo)` | Balance / purchasing power. |
| `queryOrderBook` | `(accountNo, { fromDate, toDate, symbol?, orderStatus?, pageIndex?, pageSize? })` | `query.orderBook`. `fromDate` and `toDate` (`YYYY/MM/DD`) are REQUIRED (typed optional to keep the signature): missing, null, empty or blank throws `ValidationError` and no frame is sent (the server answers 400004 for a bad format, 400009 for from > to). `symbol`, `orderStatus`, `pageIndex`, `pageSize` are optional. |
| `subscribeOrderEvents` / `unsubscribeOrderEvents` | `(accountNo)` | `order.<account>` (one account, no `*`). |
| `subscribePortfolioEvents` / `unsubscribePortfolioEvents` | `(accountNo)` | `portfolio.<account>`. |
| `subscribeOrderEventsWithAck` / `subscribePortfolioEventsWithAck` | `(accountNo, options?: { timeoutMs? }) => Promise<SubscribeAckResult>` | Subscribe and wait for the server ack. See below. |
| `client.subscribeWithAck` | `(channel, topics, { timeoutMs? }) => Promise<SubscribeAckResult>` | The transport version of the two above. |
| `onClose` / `lastCloseInfo` | `(info: CloseInfo) => void` / `CloseInfo \| null` | Same meaning as on the stream client: once when the server ends the connection (1006 without a close frame); not for your own `close()`, not for a handshake refusal (that is a `TradingWSError`). A command still waiting when the server closes the socket fails with `WebSocketError` ending in `(code 1008, reason "...")`. |
| `unsubscribeAllEvents` | `()` | Drop every trading subscription of the socket. |
| `command` | `(method, params) => TradingWSResponse` | Send any command, return the first response frame. |
| `close` | `()` | Close the socket. |

Property `client`: the transport (`TradingWSClient`); set `client.onEvent` to receive events.

`SubscribeAckResult { method, channel, status, message, subscribed, rejected[], partial, unparsed? }`:
- `status` is only `ok` or `error` (case-insensitive, trimmed, returned in lower case). `error` or any other value throws `TradingWSError` (`errorCode` `SUBSCRIBE_ERROR`). No ack within `timeoutMs` (default `requestTimeoutMs`) or a close while waiting throws `WebSocketError`.
- A partly refused subscribe is still `status: "ok"`: check `partial` and `rejected` (`[{ category, count }]`; categories `Invalid`, `Denied (scope)`, `Denied (account)`, `Rejected (subscription limit reached)`). Topic names are never included.
- `message` is built by the SDK from the recognised parts, not the server text; empty when nothing was recognised. `unparsed` is only present, and `true`, when part of the server text was not recognised and was dropped: treat the result as incomplete.
- Calls run one after another. Limit: the ack carries no `id`, so it is matched by method and channel only; after a timeout, a late ack can be taken by the next subscribe on the same channel, so wait and re-check before subscribing again to that channel. Known and recorded, not changed: a `code` + `msg` frame without `id` is treated as a refusal and its text goes into the error as sent; the cleaned close reason can appear in a `WebSocketError` and the log.

`TradingWSResponse.serverProcessingTime` (milliseconds, `undefined` when missing) is only on the direct reply to a command, not on pushes, subscribe acks or refusals. `tradingEventFromFrame(frame)` turns a broadcast frame `{channel, topic, data}` from `client.onEvent` into a `TradingEvent` (`kind`: `order`, `portfolio` or `unknown`; `data` as decoded) or `null`; `TradingEvent` (class), `TradingEventKind` and `tradingEventFromFrame` are exported from the package entry. Do not log the topic or `data` (they hold account numbers).

## Configuration and errors (new in 3.4.2)

| Name | What it is |
|---|---|
| `Config.maxGetRetries` | `number`, default 3, integer 0-10 (else `ValidationError`). REST GET retries on HTTP 502 / 503 / 504, connection errors and timeouts, with the old timeout retries sharing the same budget; `0` turns all GET retries off. Waits start at 0.5 s with jitter, at most 5 s each and 15 s in total; a valid `Retry-After` on 502 / 503 / 504 is honoured up to 10 s. POST / PUT / DELETE / PATCH, 4xx, 500 and 429 are not retried this way. This is a default behaviour change in 3.4.2. |
| `Config.acceptLanguage` | Optional `string`: one tag of ASCII letters, digits and `-`, at most 35 characters (`"vi"`, `"en"`, `"en-US"`); sent as `Accept-Language` on every REST request; `""` = not set; anything else throws `ValidationError` from the `Config` constructor, with a message that never repeats the value. Not sent on WebSockets. |
| `Config.maxBatchOrders` | `number`, default 20 in the SDK; the server code default is 50 (per environment, production not confirmed). |
| `RequestOptions.signal` | Optional `AbortSignal` for `RestClient.request`: cancels the call and stops the wait between GET retries (the wait after HTTP 429 is not interrupted); the error is an `SSIError` with code `ERR_CANCELED`. |
| `ForbiddenError` | Extends `AuthenticationError`; HTTP 403 (REST) and `{"code":403}` (stream). |
| `ServerErrorCode` additions | `REFRESH_TOKEN_WRONG_TYPE` (401106), `REFRESH_TOKEN_MISSING_JTI` (401107), `REFRESH_TOKEN_MISSING_KEY_ID` (401108), `REQUEST_CANCELLED` (499), `TOKEN_CLIENT_ID_MISMATCH` (500100), `TOKEN_SCOPES_CLAIM_MISSING` (500101). Names follow the English `msg` of the server's mapping; the meaning of a number differs between APIs (Data.Api / Portal.Api map 401106-401108 to trading OTP invalid / expired / device token missing, and 500100 / 500101 to internal trading engine / order router errors), so branch on number and API. On REST, 499 is HTTP 400 with `code` 499. |
| `StreamingType.FCO_ORDER` | `'fcoEvent'`. |

Four pairs of `ServerErrorCode` members share one value: 400104 (`OTP_SEND_FAILED` / `SYMBOL_REQUIRED`), 401105 (`INVALID_API_CREDENTIAL` / `TOKEN_WITHOUT_OTP`), 401114 (`PUSH_APPROVAL_PENDING` / `SMART_OTP_PENDING`), 401013 (`SIGNATURE_MISMATCH` / `SIGNATURE_INVALID`).

Messages and models: `PortfolioMessage` has `notifyId` and `connectionId` (text) and `floatingPL` / `tradingPL` (the deprecated `floatingPl` / `tradingPl` carry the same values). `OrderStatusMessage.notifyId` / `OrderMatchMessage.notifyId` give `"0"` for 0; a `notifyId` above 2^53 loses precision in `JSON.parse` unless it arrives as text. `FCOCancelResponse.username` is a non-enumerable property (read it directly, do not log it); `FCOInfo.clientId` and `FCOOrderUpdateMessage.username` print as `[redacted]` in `console.log` / default `util.inspect` but are still returned by direct access, `JSON.stringify` and spread; `console.dir`, `console.table`, `util.inspect` with `customInspect: false` and `assert` error messages (e.g. `assert.deepEqual`) still print the real value. This only reduces accidental exposure; it is not a security control.
