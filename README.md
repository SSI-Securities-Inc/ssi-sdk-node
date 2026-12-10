# SSI Node.js SDK

Node.js/TypeScript SDK cho nền tảng giao dịch chứng khoán SSI. Hỗ trợ REST API và WebSocket streaming.

[![npm version](https://img.shields.io/npm/v/@ssi.developer/ssi-sdk?logo=npm&label=npm)](https://www.npmjs.com/package/@ssi.developer/ssi-sdk)
[![npm downloads](https://img.shields.io/npm/dm/@ssi.developer/ssi-sdk?logo=npm&label=downloads)](https://www.npmjs.com/package/@ssi.developer/ssi-sdk)
[![Node version](https://img.shields.io/node/v/@ssi.developer/ssi-sdk?logo=node.js)](https://github.com/SSI-Securities-Inc/ssi-sdk-node)
[![Release](https://img.shields.io/github/v/release/SSI-Securities-Inc/ssi-sdk-node)](https://github.com/SSI-Securities-Inc/ssi-sdk-node/releases)
[![License](https://img.shields.io/github/license/SSI-Securities-Inc/ssi-sdk-node)](https://github.com/SSI-Securities-Inc/ssi-sdk-node/blob/main/LICENSE)

## Mục lục

- [Cài đặt](#cài-đặt)
- [Cấu hình](#cấu-hình)
- [Kiến trúc Client](#kiến-trúc-client)
- [Xác thực](#1-xác-thực)
- [Tài khoản](#2-tài-khoản)
- [Dữ liệu thị trường](#3-dữ-liệu-thị-trường)
- [Danh mục đầu tư](#4-danh-mục-đầu-tư)
- [Giao dịch](#5-giao-dịch)
- [Streaming realtime](#6-streaming-realtime)
- [Xử lý lỗi](#7-xử-lý-lỗi)
- [Cấu hình nâng cao](#8-cấu-hình-nâng-cao)
- [Trading WebSocket](#9-trading-websocket)
- [Tài liệu liên quan](#tài-liệu-liên-quan)

---

## Cài đặt

```bash
npm install @ssi.developer/ssi-sdk
# hoặc
yarn add @ssi.developer/ssi-sdk
# hoặc
pnpm add @ssi.developer/ssi-sdk
```

---

## Cấu hình

Tạo đối tượng `Config` (hoặc truyền trực tiếp `ConfigOptions` vào client `Auth`):

```typescript
import { Config } from '@ssi.developer/ssi-sdk';

const config = new Config({
  clientId: "YOUR_CLIENT_ID",
  apiKey: "YOUR_API_KEY",
  apiSecret: "YOUR_API_SECRET",
  privateKey: "YOUR_PRIVATE_KEY", // Private key dùng ký lệnh (Base64 XML)
});
```

**Tất cả tuỳ chọn cấu hình:**

| Tham số | Kiểu | Mặc định | Mô tả |
|---------|------|----------|-------|
| `clientId` | `string` | `""` | Client ID xác thực (bắt buộc cho danh mục đầu tư) |
| `apiKey` | `string` | `""` | API key từ SSI |
| `apiSecret` | `string` | `""` | API secret từ SSI |
| `privateKey` | `string` | `""` | Private key cho ký lệnh giao dịch |
| `apiUrl` | `string` | `"https://api.ssi.com.vn"` | URL REST API |
| `streamingUrl` | `string` | `"wss://stream.ssi.com.vn/ws/v3"` | URL WebSocket streaming |
| `timeoutMs` | `number` | `60000` | Timeout request (millisecond) |
| `maxRetries` | `number` | `5` | Số lần retry tối đa (với `GET`, tổng số lần retry còn bị giới hạn bởi `maxGetRetries`) |
| `maxGetRetries` | `number` | `3` | Số lần retry tối đa cho request `GET` (HTTP 502/503/504, lỗi kết nối, timeout). Số nguyên 0-10, `0` tắt hẳn retry `GET` (kể cả timeout); giá trị khác ném `ValidationError`. Xem mục 8 |
| `retryDelayMs` | `number` | `2000` | Delay cơ sở giữa các lần retry (exponential backoff, millisecond) |
| `rateLimitPerSecond` | `number` | `10` | Giới hạn request/giây (0 = không giới hạn). SDK còn theo header `X-RateLimit-*` của server |
| `tradingApiDomain` | `string` | `"https://api.ssi.com.vn"` | URL REST giao dịch. Còn mặc định thì đi theo `apiUrl`; getter `tradingApiUrl` |
| `tradingWsDomain` | `string` | `"wss://api.ssi.com.vn/ws/v3/trading"` | URL trading WebSocket; getter `tradingWsUrl` |
| `maxBatchOrders` | `number` | `20` | Số lệnh tối đa cho một batch (`placeBatchOrders` / `cancelBatchOrders`). Mặc định của SDK là 20; code server mặc định 50 (cấu hình theo môi trường), giá trị production chưa được xác nhận. Có đổi mặc định của SDK hay không do người có thẩm quyền quyết, chưa quyết |
| `userAgent` | `string` | *(UA trình duyệt)* | User-Agent cho HTTP, WebSocket và payload lệnh |
| `acceptLanguage` | `string` | — | Tuỳ chọn. Một language tag (`vi`, `en`, `en-US`: chữ/số ASCII và `-`, tối đa 35 ký tự), gửi trong header `Accept-Language` của mọi REST request (GET/POST/PUT/DELETE); server tìm `vi`, không thì trả tiếng Anh. Chuỗi rỗng = không đặt. Giá trị khác (có khoảng trắng, ký tự điều khiển, `,`, `;`, `_`, `*`, không phải chuỗi...) ném `ValidationError` ngay ở `new Config` / `new Auth`, thông điệp không in lại giá trị. Không áp dụng cho WebSocket |
| `downloadHosts` | `string[]` | `[]` | Tuỳ chọn. Các host bổ sung mà link tải file OHLC được phép trỏ tới, mỗi mục `host` hoặc `host:port` (không scheme/đường dẫn/userinfo/khoảng trắng; tối đa 16). Chỉ cần khi máy chủ tải khác host của `apiUrl`. Rỗng: chỉ nhận host của `apiUrl`, IP literal chỉ khi được liệt kê. Mục sai ném `ValidationError` ở `new Config`, thông điệp không in lại giá trị. Xem mục 3.1 |
| `autoReconnect` | `boolean` | `true` | Tự kết nối lại streaming khi rớt |
| `otpPollIntervalMs` | `number` | `5000` | Millisecond giữa các lần poll Smart OTP |
| `otpPollMaxWaitMs` | `number` | `60000` | Tổng millisecond chờ user approve Smart OTP |
| `proxy` | `string` | — | Proxy cho HTTP. **Không** áp dụng cho WebSocket (thư viện `ws` không hỗ trợ proxy) |
| `logLevel` | `string` | `"INFO"` | `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` (không phân biệt hoa thường). `DEBUG` còn in log request/response REST đã che thông tin nhạy cảm (xem mục 8). Log DEBUG chứa dữ liệu nghiệp vụ như nội dung lệnh và số dư dù bí mật đã được che; không bật DEBUG ở production và coi log DEBUG là dữ liệu nhạy cảm |

URL bỏ trống hoặc rỗng sẽ dùng mặc định; URL WebSocket phải là `wss://`. Truyền option không tồn tại sẽ ném `ConfigurationError`. `new Auth(config)` không sửa `config` bạn đưa vào. `Config`, `Token` và exception không in secret (`apiSecret`, `privateKey`, token đều bị che), nhưng đừng tự log chúng.

---

## Kiến trúc Client

SDK sử dụng kiến trúc **modular** gồm 4 client chuyên biệt:

| Client | Mô tả | Yêu cầu |
|--------|-------|---------|
| `Auth` | Xác thực & quản lý token | `Config` / `ConfigOptions` |
| `Data` | Dữ liệu thị trường (OHLC, chỉ số, chứng khoán) | `Auth` (không cần OTP) |
| `Trading` | Giao dịch + danh mục + tài khoản | `Auth` (cần OTP) |
| `Stream` | Streaming realtime qua WebSocket | `Auth` (cần OTP) |

**Luồng khởi tạo:**

```
Config / ConfigOptions → Auth → authenticate(otp) → Data / Trading / Stream
```

`Auth` là client gốc — quản lý REST client và token. Các client `Data`, `Trading`, `Stream` đều nhận `Auth` làm tham số và chia sẻ chung HTTP connection.

**Services được cung cấp bởi mỗi client:**

| Client | Service | Truy cập | Mô tả |
|--------|---------|---------|-------|
| `Auth` | `TokenManager` | `auth.tokenManager` | Xác thực, OTP, refresh token |
| `Data` | `MarketDataService` | `data.marketData` | OHLC, chỉ số, chứng khoán, securities summary |
| `Trading` | `TradingService` | `trading.trading` | Đặt/sửa/huỷ lệnh, sức mua/bán |
| `Trading` | `AccountService` | `trading.account` | Thông tin tài khoản |
| `Trading` | `PortfolioService` | `trading.portfolio` | Số dư, vị thế, sổ lệnh, PPMMR |
| `Stream` | `StreamingService` | `stream.streaming` | Subscribe/unsubscribe realtime data |

### Sử dụng TypeScript/ESM

```typescript
import { Auth, Data, Trading, Stream, Board } from '@ssi.developer/ssi-sdk';

async function main() {
  const auth = new Auth({
    clientId: "YOUR_CLIENT_ID",
    apiKey: "YOUR_API_KEY",
    apiSecret: "YOUR_API_SECRET",
    privateKey: "YOUR_PRIVATE_KEY",
  });

  // Xác thực (cần OTP cho giao dịch và streaming)
  await auth.authenticate("222222");

  // Dữ liệu thị trường
  const data = new Data(auth);
  const ohlc = await data.marketData.getOhlc1Minute("SSI");
  console.log(ohlc);

  // Giao dịch & danh mục
  const trading = new Trading(auth);
  const accounts = await trading.account.getAccountInfo();
  console.log(accounts);

  // Streaming
  const stream = new Stream(auth);
  stream.streaming.onData = (msg) => console.log('Realtime data:', msg);
  await stream.streaming.connect();
  await stream.streaming.subscribeSymbolTrade(["SSI"]);
  await stream.streaming.ping();
  await stream.streaming.wait();
}

main().catch(console.error);
```

### Chỉ dùng dữ liệu thị trường (không cần OTP)

```typescript
import { Auth, Data } from '@ssi.developer/ssi-sdk';

const auth = new Auth({
  apiKey: "YOUR_API_KEY",
  apiSecret: "YOUR_API_SECRET",
});

await auth.authenticate(); // Không cần OTP cho market data

const data = new Data(auth);
const ohlc = await data.marketData.getOhlc1Minute("SSI");
```

---

## 1. Xác thực

Dùng `Auth`. Các method của `tokenManager` được delegate trực tiếp lên client `Auth`.

### 1.1. Xác thực với OTP

```typescript
// Dùng trực tiếp trên auth (delegate từ tokenManager)
const token = await auth.authenticate("222222");
console.log(`Access token: ${token.accessToken}`);
console.log(`Expires at: ${token.expiresAt}`);

// Hoặc truy cập qua tokenManager
const token2 = await auth.tokenManager.authenticate("222222");

// Smart OTP: truyền transactionId (lấy từ requestOtp) thay vì otp —
// chỉ gọi được sau khi user đã bấm approve trên thiết bị.
const token3 = await auth.authenticate(undefined, "TRANSACTION_ID");
```

`otp` và `transactionId` loại trừ lẫn nhau — chỉ truyền một trong hai.

### 1.2. Yêu cầu gửi OTP

Cùng một endpoint cho cả 2 loại tài khoản (SMS/email hoặc Smart OTP) — server
tự quyết định cách gửi OTP dựa trên cách tài khoản đã đăng ký:

```typescript
const result = await auth.requestOtp();
console.log(result);
```

**Tài khoản đã kích hoạt Smart OTP có 2 cách để xác thực:**

1. **Approve trên app** — gọi `requestOtp()` để bắn yêu cầu lên thiết bị,
   lấy `transactionId`, rồi dùng `ensureAuthenticated(undefined, transactionId)` để
   SDK tự poll cho đến khi user bấm approve.
2. **Lấy mã trực tiếp trên app** — mở app Smart OTP, đọc mã hiển thị sẵn, rồi
   điền thẳng mã đó vào `ensureAuthenticated("123456")` (hoặc `authenticate("123456")`)
   — **không cần** gọi `requestOtp()` trước.

Cần kiểu rõ ràng thì dùng `requestOtpTyped()` (trả `OTPResponse`; `transactionId` chỉ có với Smart OTP):

```typescript
const otp = await auth.requestOtpTyped();
if (otp.transactionId) await auth.ensureAuthenticated(undefined, otp.transactionId);
```

### 1.3. Làm mới token

```typescript
const token = await auth.refresh();
```

### 1.4. Tự động đảm bảo xác thực

```typescript
// 1) Refresh nếu có refresh token còn dùng được
const accessToken1 = await auth.ensureAuthenticated();

// 2) OTP thường (SMS/email) hoặc mã Smart OTP lấy trực tiếp trên app
const accessToken2 = await auth.ensureAuthenticated("222222");

// 3) Smart OTP dạng push-approval (truyền transactionId lấy từ requestOtp)
const otpResult = await auth.requestOtp();
const transactionId = (otpResult.data as any)?.transactionId;
const accessToken3 = await auth.ensureAuthenticated(
  undefined,
  transactionId,
  5000, // pollIntervalMs (mặc định 5000ms)
  6     // pollMaxRetries (mặc định 6 lần)
);
```

### 1.5. Kiểm tra trạng thái token

```typescript
console.log(auth.getToken());                       // Token object hoặc null
console.log(auth.tokenManager.getAccessToken());   // Access token string hoặc undefined
console.log(auth.tokenManager.isTokenExpired());   // true/false
console.log(auth.tokenManager.hasRefreshToken());  // true/false
console.log(auth.canRefresh);                      // refresh token còn dùng được?
```

---

## 2. Tài khoản

Truy cập qua `trading.account` (client `Trading`).

### 2.1. Lấy danh sách tài khoản

```typescript
const accounts = await trading.account.getAccountInfo();

for (const acc of accounts) {
  console.log(`${acc.accountNo} - ${acc.accountType}`);
}
```

**Trả về:** `Promise<Account[]>` — mỗi `Account` có:
- `accountNo: string` — Số tài khoản
- `accountType: AccountType` — Loại tài khoản (`EQUITY`, `EQUITY_MARGIN`, `DERIVATIVE`)

---

## 3. Dữ liệu thị trường

Truy cập qua `data.marketData` (client `Data`).

> **Lưu ý:** `Data` chỉ cần `auth.authenticate()` (không cần OTP).

### Tổng quan method

| Nhóm | Method | Mô tả |
|------|--------|-------|
| **OHLC trong ngày** | `getOhlc1Minute(symbol)` | Nến 1 phút |
| | `getOhlc3Minute(symbol)` | Nến 3 phút |
| | `getOhlc5Minute(symbol)` | Nến 5 phút |
| | `getOhlc15Minute(symbol)` | Nến 15 phút |
| | `getOhlc1Hour(symbol)` | Nến 1 giờ |
| **OHLC lịch sử** | `getOhlc1MinuteHistorical(symbol, from, to, page, size)` | 1 phút |
| | `getOhlc3MinuteHistorical(...)` | 3 phút |
| | `getOhlc5MinuteHistorical(...)` | 5 phút |
| | `getOhlc15MinuteHistorical(...)` | 15 phút |
| | `getOhlc1HourHistorical(...)` | 1 giờ |
| | `getOhlc1DayHistorical(...)` | 1 ngày |
| | `getOhlc1WeekHistorical(...)` | Ngừng hỗ trợ: ném `ValidationError` (server từ chối timeframe này) |
| | `getOhlc1MonthHistorical(...)` | Ngừng hỗ trợ: ném `ValidationError` |
| **OHLC mọi trang** | `iterOhlc(symbol, timeframe, from?, to?, size?)` | Async generator, tự lật trang |
| | `getOhlcAll(symbol, timeframe, from?, to?, size?, ascending?)` | Gom toàn bộ nến trong khoảng |
| **Tải file OHLC** (chỉ Node) | `downloadOhlcByDate(symbol, timeframe, date, destDir, options?)` | Tải file Parquet phủ một ngày |
| | `downloadOhlcByRange(symbol, timeframe, fromDate, toDate, destDir, options?)` | Tải file phủ một khoảng ngày |
| | `downloadOhlcByYear(symbol, timeframe, year, destDir, options?)` | Tải file của cả một năm |
| | `downloadOhlcDailyHistory(symbol, destDir, options?)` | Tải một file nến ngày chứa toàn bộ lịch sử |
| **Chỉ số** | `getIndexes()` | Tất cả chỉ số |
| | `getIndexesByBoard(board)` | Chỉ số theo sàn |
| **Index Summary** | `getIndexSummary(index)` | Summary chỉ số hiện tại |
| | `getIndexSummaryHistorical(index, tradingDate)` | Summary chỉ số lịch sử |
| | `getBoardSummary(board)` | Summary sàn hiện tại |
| | `getBoardSummaryHistorical(board, tradingDate)` | Summary sàn lịch sử |
| **Chứng khoán** | `getSecuritiesInfo(symbol)` | Thông tin 1 mã |
| | `getSecuritiesInfoByIndex(index)` | Theo chỉ số |
| | `getSecuritiesInfoByBoard(board)` | Theo sàn |
| **Securities Summary** | `getSecuritiesSummary(symbol)` | Summary mã hiện tại |
| | `getSecuritiesSummaryHistorical(symbol, from, to)` | Summary mã lịch sử |
| | `getSecuritiesSummaryByIndex(index)` | Summary theo chỉ số |
| | `getSecuritiesSummaryByIndexHistorical(index, from, to)` | Summary chỉ số lịch sử |
| **Master Data** | `getMasterData()` | Giá trần/sàn/tham chiếu tất cả mã hôm nay |
| | `getMasterDataHistorical(from, to)` | Giá trần/sàn/tham chiếu tất cả mã trong khoảng ngày |
| **Corporate Actions** | `getCorporateActions(symbol?, language = "vn")` | Sự kiện quyền (cổ tức, thưởng, phát hành...) hôm nay |
| | `getCorporateActionsHistorical(from, to, symbol?, language = "vn")` | Sự kiện quyền trong khoảng ngày (tối đa 5 ngày) |

### 3.1. Dữ liệu OHLC (nến)

SDK cung cấp các method OHLC theo từng timeframe:

**Lấy dữ liệu trong ngày (không cần truyền ngày):**

```typescript
// OHLC 1 phút trong ngày
const ohlc = await data.marketData.getOhlc1Minute("SSI");
for (const candle of ohlc) {
  console.log(`${candle.tradingDate}: O=${candle.openPrice} H=${candle.highPrice} L=${candle.lowPrice} C=${candle.closePrice} V=${candle.volume}`);
}
```

**Lấy dữ liệu lịch sử (truyền khoảng ngày + phân trang):**

```typescript
// OHLC 1 ngày lịch sử
const ohlc = await data.marketData.getOhlc1DayHistorical(
  "SSI",
  "2026/03/01 00:00:00",
  "2026/03/27 23:59:59",
  1,
  100
);
```

**Trả về:** `Promise<OHLCData[]>` — mỗi `OHLCData` có:
- `symbol`, `tradingDate`, `openPrice`, `highPrice`, `lowPrice`, `closePrice`, `volume`, `value`
- Từ 3.4.2, mỗi `OHLCData`, `MarketIndexSummary`, `SecuritiesSummary` và `SecuritiesInfo` còn có các trường chuỗi tuỳ chọn `<tên>Raw` (41 trường, ví dụ `openPriceRaw`, `volumeRaw`, `indexValueRaw`, `iNavRaw`): giá trị đúng như Data API gửi (`""` khi thiếu hoặc null). Trường `number` cũ không đổi và chỉ gần đúng; cần thập phân chính xác thì dùng chuỗi `...Raw` (hoặc thư viện decimal). Số JSON từ server được đổi sang chuỗi, và chữ số mà `JSON.parse` đã làm tròn thì không khôi phục được. Kiểu khai báo là optional (`string | undefined`) dù SDK luôn gán.

```typescript
const exact = bars[0].closePriceRaw; // ví dụ "26.4", "" nếu thiếu
```

- `volume` của OHLC được đọc bằng phép đổi nguyên (`toInt`) nên cắt phần thập phân; cần khối lượng đúng thì dùng `volumeRaw`.
- `SecuritiesInfo.index` và `SecuritiesSummary.ceiling` / `floor` / `refPrice` được đánh dấu `@deprecated`: server không gửi các trường này nên luôn là `undefined`. Dùng `iIndex` cho mã chỉ số của một chứng khoán và `getMasterData()` cho giá trần, sàn, tham chiếu. Chưa bị xoá (xoá ở bản major).

**Tham số historical:**

| Tham số | Kiểu | Mặc định | Mô tả |
|---------|------|----------|-------|
| `symbol` | `string` | *(bắt buộc)* | Mã chứng khoán |
| `from` | `string` | *(bắt buộc)* | Ngày bắt đầu (định dạng `YYYY/MM/DD` hoặc `YYYY/MM/DD HH:mm:ss`) |
| `to` | `string` | *(bắt buộc)* | Ngày kết thúc |
| `page` | `number` | `1` | Trang hiện tại |
| `size` | `number` | `1000` | Số bản ghi/trang |

**Duyệt toàn bộ nến trong khoảng (tự lật trang):**

```typescript
for await (const bar of data.marketData.iterOhlc("SSI", "1D", "2026/01/01", "2026/03/31")) {
  console.log(bar.tradingDate, bar.closePrice);
}
const all = await data.marketData.getOhlcAll("SSI", "1D", "2026/01/01", "2026/03/31");
```

`from`/`to` chỉ có ngày thì SDK tự bổ sung `00:00:00` / `23:59:59` (server trả 400213 với ngày trần). `page`/`size` < 1 bị từ chối ngay ở client. `getSecuritiesSummary` và `getMasterData` tự đi theo `pagesCount`.

**Tải file OHLC (Parquet, chỉ chạy trên Node):** từ 3.4.2 có 4 method tải file nến về thư mục trên máy. SDK tự xin link tải (`GET data/file`) rồi tải từng file (`GET data/download`); SDK **không đọc** file Parquet. Hai hàm cũ `downloadOhlc1Minute` / `downloadOhlc1Day` (vốn luôn báo lỗi chưa cài đặt) đã bị gỡ hẳn, không còn alias.

| Method | Mô tả |
|--------|-------|
| `downloadOhlcByDate(symbol, timeframe, date, destDir, options?)` | File phủ một ngày |
| `downloadOhlcByRange(symbol, timeframe, fromDate, toDate, destDir, options?)` | File phủ một khoảng ngày |
| `downloadOhlcByYear(symbol, timeframe, year, destDir, options?)` | File của cả một năm (năm hiện tại cắt tại hôm nay, giờ Việt Nam) |
| `downloadOhlcDailyHistory(symbol, destDir, options?)` | Một file nến ngày (1d) chứa toàn bộ lịch sử |

Cả 4 trả `Promise<OhlcFile[]>`, file cũ nhất trước; không có dữ liệu thì trả mảng rỗng.

```typescript
import { Timeframe } from '@ssi.developer/ssi-sdk';

const dir = './ohlc'; // tự tạo nếu chưa có

// Nến 1 phút quanh một ngày (trả về nguyên file của tuần chứa ngày đó)
const byDate = await data.marketData.downloadOhlcByDate("SSI", Timeframe.MINUTE_1, "2026/11/10", dir);

// Nến 15 phút theo khoảng ngày; chuỗi "15m" cũng được nhận; ghi đè file đã có
const byRange = await data.marketData.downloadOhlcByRange("SSI", "15m", "2026/10/01", "2026/11/30", dir, { overwrite: true });

// Cả năm 2025, giới hạn tối đa 20 request
const byYear = await data.marketData.downloadOhlcByYear("SSI", Timeframe.MINUTE_15, 2025, dir, { maxRequests: 20 });

// Lịch sử nến ngày, tự hủy sau 10 phút
const daily = await data.marketData.downloadOhlcDailyHistory("SSI", dir, { signal: AbortSignal.timeout(10 * 60_000) });

for (const f of byDate) {
  console.log(f.path, f.periodStart, f.periodEnd, f.sizeBytes, f.alreadyExisted);
}
```

**Đầu vào:**
- `symbol`: 1-12 chữ cái/chữ số ASCII. `timeframe`: chỉ `1m` và `15m` (`Timeframe.MINUTE_1` / `Timeframe.MINUTE_15` hoặc chuỗi `"1m"` / `"15m"`) cho 3 method theo ngày/khoảng/năm; nến 1d chỉ qua `downloadOhlcDailyHistory`.
- Ngày là ngày có thật, định dạng `YYYY/MM/DD`. `date`/`toDate` ở tương lai (so với hôm nay giờ Việt Nam) và `year` ở tương lai bị từ chối bằng `ValidationError`, `fromDate` không được sau `toDate`. `destDir` phải là chuỗi không rỗng (không chỉ khoảng trắng). Đầu vào sai ném `ValidationError` trước khi tải.
- Khoảng nến 1 phút được SDK chia thành các request tối đa 2 tháng; khoảng cần quá `maxRequests` request bị từ chối ngay.

**`options` (`OhlcDownloadOptions`, đều tuỳ chọn; khóa lạ bị từ chối bằng `ValidationError`):**

| Tuỳ chọn | Kiểu | Mặc định | Mô tả |
|----------|------|----------|-------|
| `overwrite` | `boolean` | `false` | `true` thì tải lại và thay file đã có |
| `signal` | `AbortSignal` | — | Hủy giữa chừng (lỗi `SSIError` mã `ERR_CANCELED`), file tạm được xoá |
| `maxFileBytes` | `number` | 2 GiB | Kích thước tối đa mỗi file (số nguyên >= 1, byte) |
| `maxRequests` | `number` | `60` | Số request `data/file` tối đa để phủ khoảng ngày đã yêu cầu (số nguyên >= 1); khoảng cần nhiều hơn bị từ chối trước khi gọi. Request xin lại link khi retry không tính vào số này |
| `fileTimeoutMs` | `number` | 30 phút | Hạn chót TỔNG cho một file, tính cả retry (số nguyên >= 1, millisecond) |

**Kết quả `OhlcFile` (7 trường, không chứa link hay token):** `path` (đường dẫn tuyệt đối), `symbol` (chữ hoa), `timeframe`, `periodStart` / `periodEnd` (chuỗi `YYYY-MM-DD` ngày đầu và ngày cuối mà FILE phủ, hoặc `null` với 1d), `sizeBytes`, `alreadyExisted` (`true` khi file đã có sẵn và `overwrite` là `false` nên không tải).

**Cần biết khi dùng:**
- File trả về NGUYÊN theo tuần (1m, thứ Hai đến Chủ nhật), theo tháng (15m) hoặc toàn lịch sử (1d). Vì vậy file có thể chứa dữ liệu ngoài khoảng bạn yêu cầu; bạn tự lọc.
- Mặc định KHÔNG ghi đè file đã có. Với kỳ hiện tại (tuần/tháng chưa kết thúc) điều đó giữ lại bản cũ, thiếu dữ liệu mới; dùng `overwrite: true` để làm mới.
- Tên file: `<MÃ>_1m_<DDMMYYYY>.parquet`, `<MÃ>_15m_<MMYYYY>.parquet`, `<MÃ>.parquet` (1d). File được ghi với quyền `0o600` (chỉ có hiệu lực trên Unix).
- Tải lần lượt từng file. Lỗi giữa chừng dừng ngay và KHÔNG trả kết quả một phần; file đã tải xong vẫn nằm trên đĩa, chạy lại với `overwrite: false` sẽ tiếp tục phần còn lại. File tạm `.part` có thể còn sót nếu tiến trình bị kill.
- Chỉ chạy trên Node (dùng `node:fs`), không chạy trên trình duyệt.
- Tính năng chưa được kiểm chứng với server thật.

**Cấu hình `downloadHosts`:** link tải mặc định chỉ được trỏ tới host của `apiUrl`. Nếu máy chủ tải file khác host API thì liệt kê host đó trong `Config`, mỗi mục là `host` hoặc `host:port` (không scheme, đường dẫn, userinfo hay khoảng trắng; tối đa 16; mặc định rỗng). IP literal chỉ được chấp nhận khi có trong danh sách này. Đây là cấu hình của `Config`, không phải option từng lời gọi.

```typescript
const config = new Config({ /* ... */ downloadHosts: ["files.example.com", "files2.example.com:8443"] }); // ví dụ
```

**Bảo mật:** link tải chứa token nên SDK không bao giờ in/ghi link (không đưa vào log, lỗi hay kết quả); chỉ gửi access token tới host hợp lệ (host của `apiUrl` hoặc mục trong `downloadHosts`), link phải là `https` (trừ khi `apiUrl` của `Config` là `http`, dùng cho thử nghiệm cục bộ); không theo redirect. Bạn cũng đừng tự log hay lưu link.

**Lỗi:**

| Lỗi | Khi nào |
|-----|---------|
| `ValidationError` | Đầu vào hoặc option sai; `destDir` không dùng được (không phải thư mục, không ghi được); đích đã tồn tại mà không phải file thường; mục `downloadHosts` sai |
| `APIError` / `SSIError` | Lỗi API, mạng, link/phản hồi sai dạng (kể cả `files` thiếu hoặc `null`), redirect, file quá lớn hoặc rỗng, lỗi TLS (không retry), hết hạn chót `fileTimeoutMs` (là lỗi cuối, không retry), hủy bằng `signal` (`ERR_CANCELED`) |
| `SSIError` mã `FILE_WRITE_FAILED` / `DEST_OUTSIDE` | Lỗi ghi file cục bộ (ghi, đầy đĩa hoặc đưa file vào đúng chỗ thất bại) / đường dẫn đích thoát khỏi `destDir`. Đây không phải `ValidationError` |
| HTTP `401` (`AuthenticationError`) | Chưa có access token hoặc server từ chối token ở bước tải: không retry |
| Mã server `403214` (`ForbiddenError`) | Token bị từ chối: thử lại 1 lần với link mới cho file đó, vẫn lỗi thì ném |
| Mã server `429212` (`RateLimitError`) | Quá nhiều lượt tải song song: chờ (theo `Retry-After`, không có thì 1 giây nhân đôi; hơn 30 giây thì ném lỗi) rồi dùng lại link; tối đa 3 lần thử |
| Mã server `404214` (`APIError`) | Không có file: không retry |
| Mã server `503207` (`APIError`) | Server chưa kiểm được trạng thái token: chờ ngắn, xin link mới và thử lại; tối đa 3 lần thử |

Lỗi ở bước tải chỉ giữ thông điệp đã lọc và header `retry-after`.

Ở cả hai bước (liệt kê `GET data/file` và tải file), văn bản do server trả về được làm sạch trước khi đưa vào lỗi: thông điệp, `responseBody` và `cause` không chứa `Bearer <giá trị>`, `token=<giá trị>` hay link mà server phản chiếu lại (bước liệt kê bỏ `cause`). Ngoại lệ: `error.headers` của lỗi ở bước liệt kê vẫn giữ nguyên các header server trả về, chỉ làm sạch các mẫu trên bên trong giá trị (giá trị trần không có tiền tố `Bearer ` hoặc `token=` thì vẫn còn). Đừng log hay chuyển tiếp `error.headers` của bước này.

**Tự lọc dữ liệu trong file Parquet:** SDK không đọc Parquet, bạn tự đọc file rồi lọc theo thời gian. Có thể dùng một thư viện đọc Parquet cho Node (ví dụ `hyparquet` hoặc `parquetjs`) hoặc công cụ khác đọc được Parquet. Tên và kiểu các cột (kể cả cột thời gian): xem schema do nhà cung cấp dữ liệu cung cấp; tài liệu này không nêu vì chưa được xác minh. Dùng `periodStart` / `periodEnd` để biết file phủ khoảng nào.

### 3.2. Danh sách chỉ số thị trường

```typescript
import { Board } from '@ssi.developer/ssi-sdk';

// Lấy tất cả chỉ số
const indices = await data.marketData.getIndexes();

// Lấy theo sàn
const hoseIndices = await data.marketData.getIndexesByBoard(Board.HOSE);

for (const idx of indices) {
  console.log(`${idx.index} - ${idx.indexName}`);
}
```

**Trả về:** `Promise<MarketIndexes[]>` — mỗi item có: `index`, `indexName`, `board`

### 3.3. Tổng hợp chỉ số (Index Summary)

```typescript
// Summary hiện tại
const summary = await data.marketData.getIndexSummary("VNINDEX");
if (summary) {
  console.log(`${summary.indexValue} (${summary.indexChange >= 0 ? '+' : ''}${summary.indexChange.toFixed(2)})`);
}

// Summary lịch sử
const summaryHist = await data.marketData.getIndexSummaryHistorical("VNINDEX", "2025/01/15");

// Summary theo sàn
const boardSummary = await data.marketData.getBoardSummary(Board.HOSE);

// Summary sàn lịch sử
const boardSummaryHist = await data.marketData.getBoardSummaryHistorical(Board.HOSE, "2025/01/15");
```

**Trả về:** `Promise<MarketIndexSummary | null>`

### 3.4. Thông tin chứng khoán

```typescript
// Lấy thông tin 1 mã
const info = await data.marketData.getSecuritiesInfo("SSI");

// Lấy theo chỉ số
const securities = await data.marketData.getSecuritiesInfoByIndex("VN30");

// Lấy theo sàn
const hoseSecurities = await data.marketData.getSecuritiesInfoByBoard(Board.HOSE);
```

**Trả về:** `Promise<SecuritiesInfo | null>` hoặc `Promise<SecuritiesInfo[]>`

### 3.5. Tổng hợp chứng khoán (Securities Summary)

```typescript
// Summary hiện tại
const summary = await data.marketData.getSecuritiesSummary("SSI");

// Summary lịch sử
const summaryHist = await data.marketData.getSecuritiesSummaryHistorical(
  "SSI",
  "2025/01/01",
  "2025/01/31"
);

// Summary theo chỉ số
const summaryIndex = await data.marketData.getSecuritiesSummaryByIndex("VN30");

// Summary theo chỉ số lịch sử
const summaryIndexHist = await data.marketData.getSecuritiesSummaryByIndexHistorical(
  "VN30",
  "2025/01/01",
  "2025/01/31"
);
```

**Trả về:** `Promise<SecuritiesSummary[]>`

### 3.6. Master Data (giá trần/sàn/tham chiếu)

SDK tự động gọi hết các trang (API endpoint này phân trang), không cần tự truyền page/size.

```typescript
// Hôm nay
const result = await data.marketData.getMasterData();

// Khoảng ngày tự chọn
const resultHist = await data.marketData.getMasterDataHistorical(
  "2026/08/05",
  "2026/08/06"
);

for (const item of result) {
  console.log(`${item.board} ${item.symbol}: trần=${item.ceiling} sàn=${item.floor} TC=${item.refPrice}`);
}
```

**Trả về:** `Promise<MasterData[]>` — mỗi `MasterData` có: `board`, `symbol`, `tradingDate`, `ceiling`, `floor`, `refPrice`.

### 3.7. Corporate Actions (sự kiện quyền)

`GET /api/v3/data/corporateActions`. SDK tự gọi hết các trang (pageSize 100). Hai method tách theo thời điểm:

```typescript
// Hôm nay (mọi mã, hoặc 1 mã)
const today = await data.marketData.getCorporateActions();
const gda = await data.marketData.getCorporateActions("GDA", "en");

// Quá khứ: khoảng ngày tối đa 5 ngày
const past = await data.marketData.getCorporateActionsHistorical(
  "2026/10/08",
  "2026/10/12",
  undefined, // undefined = tất cả mã
  "vn"       // "vn" (mặc định) hoặc "en"
);
for (const e of past) {
  console.log(e.symbol, e.eventTitle, e.exrightDate, e.recordDate, e.issueDate, e.exchange, e.ratio);
}
```

**Trả về:** `Promise<CorporateAction[]>` — `symbol`, `eventTitle`, `exrightDate`, `recordDate`, `issueDate`, `exchange`, `ratio`.
Tất cả là `string` đúng như server trả (ngày `YYYY/MM/DD`, `ratio` không ép kiểu); sự kiện mới công bố có thể có `exrightDate` / `ratio` rỗng `""`.
SDK kiểm tra trước khi gọi: ngày đúng `YYYY/MM/DD`, `from <= to`, khoảng tối đa 5 ngày, `symbol` chữ-số tối đa 20 ký tự, `language` là `vn`/`en`
(sai thì `ValidationError`, không gọi mạng).

---

## 4. Danh mục đầu tư

Truy cập qua `trading.portfolio` (client `Trading`).

### Tổng quan method

| Nhóm | Method | Trả về |
|------|--------|--------|
| **Số dư** | `getEquityBalance(accountNo)` | `EquityAccountBalance` |
| | `getDerivativeBalance(accountNo)` | `DerivativeAccountBalance` |
| **Vị thế** | `getEquityPositions(accountNo)` | `EquityPosition[]` |
| | `getDerivativePositions(accountNo)` | `AllDerivativePosition` |
| | `getOpenDerivativePositions(accountNo)` | `DerivativePosition[]` |
| | `getClosedDerivativePositions(accountNo)` | `DerivativePosition[]` |
| **Sổ lệnh** | `getTodayOrders(accountNo)` | `Order[]` |
| | `getHistoricalOrders(accountNo, from, to)` | `Order[]` |
| **PPMMR** | `getEquityPpmmr(accountNo)` | `EquityPPMMR` |
| | `getDerivativePpmmr(accountNo)` | `DerivativePPMMR` |

### 4.1. Số dư tài khoản

```typescript
// Số dư tài khoản cơ sở
const equityBalance = await trading.portfolio.getEquityBalance("1234561");
console.log(`Available cash: ${equityBalance.accountBalance}`);

// Số dư tài khoản phái sinh
const derivativeBalance = await trading.portfolio.getDerivativeBalance("1234568");
```

`EquityAccountBalance` có 5 cờ `hasInterestLoan`, `hasOverdueFeeLoan`, `hasAdvanceCashT0`, `hasAdvanceCashT1`, `hasDividend`. Với tài khoản cơ sở, server hiện gửi `interestLoan`, `overdueFeeLoan`, `advancedCashT0`, `advancedCashT1`, `dividend` là `null` (hoặc không gửi), nên các thuộc tính số tương ứng đọc ra `0`, giống hệt một giá trị 0 thật. Cờ chỉ `true` khi response đó có số; dùng nó để phân biệt "0" với "không có". Cờ được đặt theo từng response (không theo loại tài khoản); SDK luôn đặt khi parse, kiểu khai báo là optional chỉ để object literal tự dựng vẫn biên dịch được. Kiểu và mặc định của thuộc tính số không đổi.

### 4.2. Vị thế (Positions)

```typescript
// Vị thế cơ sở
const positions = await trading.portfolio.getEquityPositions("1234561");
for (const pos of positions) {
  console.log(`${pos.symbol}: ${pos.quantity} cp | Giá vốn: ${pos.costPrice}`);
}

// Vị thế phái sinh (tất cả vị thế mở/đóng)
const derivativePositions = await trading.portfolio.getDerivativePositions("1234568");

// Chỉ vị thế mở phái sinh
const openPos = await trading.portfolio.getOpenDerivativePositions("1234568");

// Tham số cuối (tuỳ chọn): querySummary (mặc định true)
const noSummary = await trading.portfolio.getEquityPositions("1234561", { querySummary: false });
```

Bốn hàm vị thế nhận `options?: { querySummary?: boolean }`; giá trị không phải boolean ném `ValidationError`. `querySummary` được truyền thẳng cho server, SDK không diễn giải `querySummary=false`.

### 4.3. Sổ lệnh (Order Book)

```typescript
// Lệnh trong ngày
const todayOrders = await trading.portfolio.getTodayOrders("1234561");

// Lệnh lịch sử
const historicalOrders = await trading.portfolio.getHistoricalOrders(
  "1234561",
  "2025/01/01",
  "2025/01/31"
);

// Lọc thêm (tuỳ chọn): symbol, orderStatus
const vnmOrders = await trading.portfolio.getTodayOrders("1234561", { symbol: "VNM" });
```

`getTodayOrders(accountNo, options?)` và `getHistoricalOrders(accountNo, from, to, options?)` nhận `options?: { symbol?, orderStatus? }` (cắt khoảng trắng; rỗng/trắng thì không gửi; không phải chuỗi thì ném `ValidationError`). `symbol` và `orderStatus` truyền thẳng cho server, không validate định dạng. Lời gọi cũ không đổi.

### 4.4. PPMMR (Purchasing Power / Margin Maintenance Ratio)

```typescript
// PPMMR cơ sở
const equityPpmmr = await trading.portfolio.getEquityPpmmr("1234561");
console.log(`Purchasing power: ${equityPpmmr.purchasingPower}`);

// PPMMR phái sinh
const derivativePpmmr = await trading.portfolio.getDerivativePpmmr("1234568");
```

---

## 5. Giao dịch

Truy cập qua `trading.trading` (client `Trading`).

### Tổng quan method

| Nhóm | Method | Trả về |
|------|--------|--------|
| **Đặt lệnh** | `placeOrder(accountNo, symbol, side, quantity, price, orderType)` | `PlaceOrderResponse` |
| | `placeLimitOrder(accountNo, symbol, side, quantity, price)` | `PlaceOrderResponse` |
| | `placeMarketOrder(accountNo, symbol, side, quantity)` | `PlaceOrderResponse` |
| | `placeAtoOrder(accountNo, symbol, side, quantity)` | `PlaceOrderResponse` |
| | `placeAtcOrder(accountNo, symbol, side, quantity)` | `PlaceOrderResponse` |
| **Sửa lệnh** | `modifyOrderPrice(accountNo, clientRequestId, price)` | `ModifyOrderResponse` |
| | `modifyOrderPriceByOrderId(accountNo, orderId, price)` | `ModifyOrderResponse` |
| | `modifyOrderQuantity(accountNo, clientRequestId, quantity)` | `ModifyOrderResponse` |
| | `modifyOrderQuantityByOrderId(accountNo, orderId, quantity)` | `ModifyOrderResponse` |
| **Huỷ lệnh** | `cancelOrder(accountNo, clientRequestId)` | `CancelOrderResponse` |
| | `cancelOrderById(accountNo, orderId)` | `CancelOrderResponse` |
| **Batch** | `placeBatchOrders(orders)` | `BatchOrderResponse` |
| | `cancelBatchOrders(orders)` | `BatchOrderResponse` |
| **Sức mua/bán** | `getMaxBuySell(accountNo, symbol, price)` | `MaxBuySellResponse` |
| | `getMaxBuySellAtMarketPrice(accountNo, symbol)` | `MaxBuySellResponse` |

### 5.1. Đặt lệnh

Mọi method `place*` nhận thêm `clientRequestId` (tuỳ chọn, tối đa 20 ký tự) làm idempotency key. Lệnh chỉ được gửi **một lần**: SDK không bao giờ tự retry khi timeout. Gặp lỗi mạng thì tra sổ lệnh theo `clientRequestId` trước khi gửi lại. Giá gửi đi là chuỗi thập phân thường (không dạng mũ); `quantity` phải là số nguyên dương; lệnh LO thiếu giá bị từ chối. Tên cũ `modifyOrderPriceById` / `modifyOrderQuantityById` vẫn chạy nhưng đã deprecated.

```typescript
import { OrderSide, OrderType } from '@ssi.developer/ssi-sdk';

// Lệnh giới hạn (LO)
const result = await trading.trading.placeLimitOrder(
  "1234561",
  "SSI",
  OrderSide.BUY,
  100,
  66000
);
console.log(`Order ID: ${result.orderId}, Status: ${result.status}`);

// Lệnh thị trường (MTL)
const marketOrder = await trading.trading.placeMarketOrder(
  "1234561",
  "SSI",
  OrderSide.BUY,
  100
);
```

**Loại lệnh (`OrderType`):**

| Giá trị | Mô tả |
|---------|-------|
| `OrderType.LO` | Lệnh giới hạn (Limit Order) |
| `OrderType.MTL` | Lệnh thị trường (Market To Limit) |
| `OrderType.MP` | Lệnh thị trường (Market Price) |
| `OrderType.ATO` | Lệnh mở cửa (At The Open) |
| `OrderType.ATC` | Lệnh đóng cửa (At The Close) |
| `OrderType.MOK` | Match Or Kill |
| `OrderType.MAK` | Match And Kill |
| `OrderType.PLO` | Post Lunch Order |

### 5.2. Sửa lệnh

Chỉ có thể sửa **giá** hoặc **số lượng** (không đồng thời).

```typescript
// Sửa giá theo orderId
const result = await trading.trading.modifyOrderPriceByOrderId(
  "1234561",
  "ORD123",
  68000
);
```

### 5.3. Huỷ lệnh

```typescript
// Huỷ lệnh theo orderId
const result = await trading.trading.cancelOrderById("1234561", "ORD123");
```

### 5.3a. Lệnh batch

```typescript
const res = await trading.trading.placeBatchOrders([
  { accountNo: "1234561", symbol: "SSI", side: OrderSide.BUY, quantity: 100, price: 25000, orderType: OrderType.LO },
  { accountNo: "1234561", symbol: "HPG", side: OrderSide.BUY, quantity: 200, price: 27000, orderType: OrderType.LO },
]);
await trading.trading.cancelBatchOrders([{ accountNo: "1234561", orderId: "ORD123" }]);
```

Tối đa `Config.maxBatchOrders` lệnh mỗi request: mặc định của SDK là 20, còn code server mặc định 50 (cấu hình theo môi trường, giá trị production chưa xác nhận; đặt `maxBatchOrders` nếu cần cỡ khác). Ký trên toàn bộ body; một lệnh sai thì cả batch bị từ chối. Khi huỷ, mỗi phần tử cần `orderId` hoặc `clientRequestId`.

### 5.4. Sức mua/bán tối đa

```typescript
const maxBS = await trading.trading.getMaxBuySell("1234561", "SSI", 66000);
console.log(`Max buy: ${maxBS.maxBuyQuantity}`);
```


### 5.5. Lệnh điều kiện (Flexible Conditional Orders - FCO)

SDK hỗ trợ 7 loại lệnh điều kiện linh hoạt FCO, tra cứu danh sách lệnh FCO, nhật ký sổ lệnh FCO và hủy lệnh FCO:

```typescript
import { FCOOperator, FCOStatus, OrderSide, OrderType, fromBeginningOfDay, fromEndOfDay } from '@ssi.developer/ssi-sdk';

const accountNo = "1234561";
const fromDate = fromBeginningOfDay(); // "YYYY/MM/DD 00:00:00"
const toDate = fromEndOfDay();           // "YYYY/MM/DD 23:59:59"

// 1. Đặt lệnh GTD (Good Till Date)
const gtd = await trading.trading.placeFcoGtd(
  accountNo, "SSI", OrderSide.BUY, 100, 25000, 500, fromDate, toDate
);
console.log(`FCO ID: ${gtd.fcoId}`);

// 2. Đặt lệnh Stop Market
const stop = await trading.trading.placeFcoStop(
  accountNo, "SSI", OrderSide.SELL, 100, 24000, FCOOperator.LESSER_OR_EQUAL, fromDate, toDate
);

// 3. Đặt lệnh Stop Limit
const stopLimit = await trading.trading.placeFcoStopLimit(
  accountNo, "SSI", OrderSide.BUY, 100, 25500, 500, 25000, FCOOperator.GREATER_OR_EQUAL, fromDate, toDate
);

// 4. Đặt lệnh Trailing Stop
const trailing = await trading.trading.placeFcoTrailingStop(
  accountNo, "SSI", OrderSide.BUY, 100, 26000, 1000, fromDate, toDate
);

// 5. Đặt lệnh OCO (One-Cancels-the-Other)
const oco = await trading.trading.placeFcoOco(
  accountNo, "SSI", OrderSide.SELL, 100, 30000, 24000, OrderType.MTL, OrderType.MTL, 500, 500, fromDate, toDate
);

// 6. Tra cứu danh sách lệnh FCO
const fcoList = await trading.trading.getFcoByAccountNo(accountNo, 1, 10);
console.log(`FCO items: ${fcoList.fcoList.length}`);

// 7. Hủy lệnh FCO
await trading.trading.cancelFco(gtd.fcoId);
```

| Method | Mô tả |
|--------|-------|
| `placeFcoGtd(...)` | Đặt lệnh GTD (Good Till Date) |
| `placeFcoStop(...)` | Đặt lệnh Stop Market |
| `placeFcoStopLimit(...)` | Đặt lệnh Stop Limit |
| `placeFcoTrailingStop(...)` | Đặt lệnh Trailing Stop Market |
| `placeFcoTrailingStopLimit(...)` | Đặt lệnh Trailing Stop Limit |
| `placeFcoOco(...)` | Đặt lệnh OCO (One Cancels the Other) |
| `placeFcoBullBear(...)` | Đặt lệnh Bull Bear |
| `cancelFco(fcoId, code?)` | Hủy lệnh FCO theo `fcoId` |
| `getFcoByAccountNo(...)` | Tra cứu danh sách FCO theo tài khoản |
| `getFcoBySymbol(...)` | Tra cứu FCO lọc theo mã chứng khoán |
| `getFcoByStatus(...)` | Tra cứu FCO lọc theo trạng thái |
| `getFcoByDate(...)` | Tra cứu FCO lọc theo khoảng ngày (chỉ ngày `YYYY/MM/DD`, không kèm giờ) |
| `getFcoById(...)` | Lấy thông tin 1 lệnh FCO theo ID |
| `getFcoOrderBook(...)` | Lấy lịch sử thực thi (Order Book) của FCO |
| `getFcoStatusHistory(fcoId)` | Các lần chuyển trạng thái của FCO |

Các method `placeFco*` nhận tham số cuối `code?` (OTP, tuỳ chọn). Ngày khi TẠO FCO phải dạng `YYYY/MM/DD HH:MM:SS`. Với tra cứu `getFcoByDate` (REST) và `listFco` (WebSocket), `fromDate`/`toDate` chỉ nhận ngày `YYYY/MM/DD`: giá trị kèm giờ (ví dụ `2026/12/01 00:00:00`) ném `ValidationError` trước khi gửi (server trả 400213 với giá trị đó, SDK không tự cắt giờ); bỏ trống = không lọc, chuỗi rỗng hoặc `null` bị từ chối. `from <= to`, cửa sổ tối đa 31 ngày. `getFcoOrderBook(fcoId, pageIndex?, pageSize?)` có phân trang tương tự `fcoOrderBook` của WebSocket. `FCOCancelResponse.username` (cả REST và WebSocket) là thuộc tính không enumerable: đọc bằng `response.username`, không hiện trong `console.log`/`JSON.stringify`/spread; đó là định danh người dùng, đừng log. `FCOInfo.clientId` (đọc từ `username` của server) và `FCOOrderUpdateMessage.username` in ra `[redacted]` khi `console.log`/`util.inspect` mặc định, nhưng truy cập trực tiếp, `JSON.stringify` và spread vẫn ra giá trị thật. `console.dir`, `console.table`, `util.inspect` với `customInspect: false` và thông báo lỗi của `assert` (ví dụ `assert.deepEqual`) VẪN in giá trị thật. Đây chỉ giảm việc lộ vô tình khi log, không phải kiểm soát bảo mật: đừng log hai trường này.

---


## 6. Streaming realtime

Truy cập qua `stream.streaming` (client `Stream`). Cần gọi `await stream.streaming.connect()` trước.

### Tổng quan method

| Nhóm | Method | Mô tả |
|------|--------|-------|
| **Kết nối** | `connect()` | Kết nối WebSocket |
| | `disconnect()` | Ngắt kết nối (async, dừng luôn vòng ping) |
| | `wait()` | Chờ nhận dữ liệu (block) |
| **Heartbeat** | `ping(onResponse?, intervalMs?)` | Ping server |
| **Subscribe mã** | `subscribeSymbol(symbols, onResponse?)` | Trade + Quote + Room |
| | `subscribeSymbolTrade(symbols, onResponse?)` | Chỉ trade |
| | `subscribeSymbolQuote(symbols, onResponse?)` | Chỉ quote (bid/ask) |
| | `subscribeSymbolRoom(symbols, onResponse?)` | Chỉ foreign room |
| | `subscribeSymbolPutThrough(symbols, onResponse?)` | Chỉ thoả thuận |
| | `subscribeSymbolOddLot(symbols, onResponse?)` | Chỉ lô lẻ |
| | `subscribeSymbolOhlcv(symbols, interval, onResponse?)` | OHLCV theo timeframe |
| **Subscribe sàn/chỉ số** | `subscribeBoard(boards, onResponse?)` | Theo sàn |
| | `subscribeIndex(indices, onResponse?)` | Theo chỉ số |
| **Subscribe giao dịch** | `subscribeOrderStatus(accountNo?, onResponse?)` | Trạng thái lệnh thường & FCO |
| | `subscribePortfolio(accountNo?, onResponse?)` | Portfolio changes |
| **Subscribe khác** | `subscribeMarket(symbols, onResponse?)` | Kênh market theo mã |
| | `subscribeMarketFlag(onResponse?)` | Cờ phiên (ATO, LO, ATC...) |
| | `subscribeIndexTrade(indices, interval?, onResponse?)` | Tick của chỉ số |
| | `subscribeIndexSummary(indices, onResponse?)` | Tổng hợp chỉ số |
| **Truy vấn** | `listSubscription(timeoutMs?)` | Các topic đang đăng ký |
| **Unsubscribe** | `unsubscribeSymbol(symbols)` | Huỷ tất cả kênh cho mã |
| | `unsubscribeSymbolTrade(symbols)` | Huỷ trade |
| | `unsubscribeSymbolQuote(symbols)` | Huỷ quote |
| | `unsubscribeSymbolRoom(symbols)` | Huỷ foreign room |
| | `unsubscribeSymbolPutThrough(symbols)` | Huỷ thoả thuận |
| | `unsubscribeSymbolOddLot(symbols)` | Huỷ lô lẻ |
| | `unsubscribeBoard(boards)` | Huỷ sàn |
| | `unsubscribeIndex(indices)` | Huỷ chỉ số |
| | `unsubscribeOrderStatus(accountNo?)`, `unsubscribePortfolio(accountNo?)` | Huỷ lệnh / portfolio |
| | `unsubscribeMarket`, `unsubscribeMarketFlag`, `unsubscribeIndexTrade`, `unsubscribeIndexSummary` | Huỷ các kênh tương ứng |
| | `unsubscribeAll()` | Huỷ mọi đăng ký của kết nối |

Tất cả `subscribe*` / `unsubscribe*` / `disconnect()` trả về `Promise`: **luôn `await`** để bắt lỗi validate và lỗi gửi (không await thì lỗi thành unhandled rejection). Có thêm alias dễ đọc: `subscribeTrades`, `subscribeQuotes`, `subscribeOrders`, `subscribeIndexTicks`, `subscribeMasterData`, `subscribeSessionFlag`... Tên `subscribeFcoOrderStatus` đã deprecated (dùng `subscribeOrderStatus`, cùng topic `order.<account>`).

Kết nối tự reconnect (backoff luỹ thừa có giới hạn, số mũ chặn ở 30, token mới mỗi lần, tự resubscribe); đừng tự tạo lại kết nối khi rớt. Trạng thái: `isConnected`, `reconnectCount`, `lastError`. Topic interval chỉ nhận `tick`, `1m`, `5m`; `buildTopic` / `buildTopics` tạo topic đã validate.
**Reconnect không replay:** server không resume phiên và không gửi lại tin đã phát trong lúc rớt nên có thể mất tin. SDK chỉ subscribe lại các topic đang đăng ký (sự kiện `reconnected`): unsubscribe không kèm topic xoá cả channel đó, tên chỉ khác hoa/thường tính là một, và tối đa 100 topic được gửi lại (giới hạn mỗi connection của server; có cảnh báo khi nhớ nhiều hơn, theo `logLevel`). Cần dữ liệu đầy đủ thì lấy lại snapshot qua REST sau khi nhận `reconnected`. Trading WebSocket cũng không resume. SDK tự tách request subscribe/unsubscribe dưới 4000 byte như biện pháp phòng thủ (server `/ws/v3` không áp giới hạn kích thước frame trong code).
`subscribeBoard`/`subscribeIndex` gửi `trade.<mã>@*` (+ `quote`, `room`): server chỉ rải sàn/rổ chỉ số ra các mã thành phần khi có `@*`.
Bộ lọc dạng `a-b` là DANH SÁCH mã nối bằng `-`, không phải khoảng theo thứ tự chữ cái: `trade.ACB-SSI-HPG@tick` đăng ký ACB, SSI và HPG. Một danh sách tối đa 100 mã khác nhau, mỗi mã 1 đến 64 ký tự chữ, số hoặc `_`, và mỗi mã tính là 1 trong giới hạn 100 subscription mỗi connection của server. Danh sách không dùng được với interval `@*` (dùng một mã chỉ số/sàn: `trade.VN30@*`). Với `order` và `portfolio`, bộ lọc là `*` hoặc một khoá tài khoản và không bao giờ bị tách theo `-`. `trade.VN30` trần chỉ là khoá chính xác; dùng `@tick` cho một mã và `@*` cho rổ/sàn. SDK từ chối trước khi gửi: mã thứ 101, mã dài hơn 64 ký tự, ký tự ngoài chữ/số/`_`, danh sách đi với `@*`. Dấu phẩy vẫn bị `ValidationError` (truyền từng mã cho `buildTopics`, mỗi mã là một topic). Nến `trade.index` (`@1m`, `@5m`) cũng nhận danh sách chỉ số cụ thể (vẫn từ chối `*`). Thông điệp lỗi của topic không hợp lệ không in lại filter.
Khi server trả ack `ok` cho subscribe/unsubscribe nhưng từ chối một phần (`Invalid`, `Denied`, hoặc `Rejected (subscription limit reached)`), SDK ghi một cảnh báo chỉ gồm loại và số lượng (không có tên topic); không có event/callback mới.

**Callbacks:**

- `onData`: `(msg: DataMessage) => void` — Nhận market data (tự động phân loại type)
- `onTrading`: `(msg: TradingMessage) => void` — Nhận sự kiện giao dịch (lệnh/portfolio)
- `onHeartbeat`: `(msg: HeartbeatMessage) => void` — Nhận heartbeat
- Callback theo loại: `onMarketFlag`, `onIndexSummary`, `onOrder`, `onOrderMatch`, `onPortfolio` (`onData`/`onTrading` vẫn nhận mọi thứ)
- `onConnection`: `(event: ConnectionEvent) => void` — Trạng thái kết nối (connected, reconnecting, ...)
- `onClose`: `(info: CloseInfo) => void` — Gọi một lần khi **server** kết thúc kết nối (hoặc kết nối đứt). `lastCloseInfo` giữ lần đóng gần nhất (`null` trước lần đầu).

```typescript
stream.streaming.onClose = (info) => console.log('closed', info.code, info.reason);
// info.code: mã đóng của WebSocket; 1006 khi socket rớt mà không có close frame.
// info.reason: text ngắn của server, tối đa 120 ký tự / 123 byte, đã bỏ ký tự điều khiển; chỉ để tham khảo, đừng parse.
// stream.streaming.lastCloseInfo: lần đóng gần nhất. Hành vi reconnect không đổi.
```

`onClose` KHÔNG được gọi khi bạn tự đóng (`disconnect()`), và KHÔNG được gọi khi server từ chối kết nối ngay lúc bắt tay (HTTP 403, hoặc close 1008 làm lời từ chối): khi đó lỗi nhận được là `AuthenticationError`, `ForbiddenError` hoặc (với trading WebSocket) `TradingWSError`. Callback ném lỗi thì SDK bắt lại (log ở mức debug).

### 6.1. Thiết lập callback

```typescript
stream.streaming.onData = (msg) => {
  console.log('Market data:', msg);
};

stream.streaming.onTrading = (msg) => {
  console.log('Trading data:', msg);
};

stream.streaming.onHeartbeat = (msg) => {
  console.log('Heartbeat status:', msg.status);
};
```

**Các message type nhận được qua `onData`:**

| Topic | Message Type | Mô tả |
|-------|-------------|-------|
| `trade.*` | `TradeMessage` | Dữ liệu khớp lệnh |
| `trade.*.<timeframe>` | `IntervalMessage` | Dữ liệu OHLCV theo interval |
| `quote.*` | `QuoteMessage` | Dữ liệu giá (bid/ask) |
| `room.*` | `ForeignRoomMessage` | Room nước ngoài |
| `market.*` | `MarketStatusMessage` | Trạng thái thị trường |
| `put.*` | `PutMessage` | Thoả thuận |
| `oddlot.*` | `OddLotMessage` | Lô lẻ |

**Các message type nhận được qua `onTrading`:**

| Topic / EventType | Message Type | Mô tả |
|-------|-------------|-------|
| `order.*` | `OrderStatusMessage` | Trạng thái lệnh thường |
| `order.*` (eventType: `fcoEvent`) | `FCOOrderUpdateMessage` | Sự kiện cập nhật lệnh điều kiện FCO |
| `portfolio.*` | `PortfolioMessage` | Thay đổi danh mục |


### 6.2. Subscribe dữ liệu thị trường

```typescript
// Subscribe tất cả kênh (trade + quote + room) cho mã
await stream.streaming.subscribeSymbol(["SSI", "HPG"]);

// Subscribe từng kênh riêng
await stream.streaming.subscribeSymbolTrade(["SSI"]);
await stream.streaming.subscribeSymbolQuote(["SSI"]);

// Subscribe OHLCV theo interval
import { Timeframe } from '@ssi.developer/ssi-sdk';
await stream.streaming.subscribeSymbolOhlcv(["SSI"], Timeframe.MINUTE_1);

// Subscribe theo sàn
await stream.streaming.subscribeBoard([Board.HOSE]);
```

### 6.3. Subscribe giao dịch (order status & portfolio)

```typescript
// Subscribe tất cả tài khoản
await stream.streaming.subscribeOrderStatus();

// Subscribe portfolio
await stream.streaming.subscribePortfolio();
```

### 6.4. Heartbeat

```typescript
// Ping một lần
await stream.streaming.ping();

// Ping tự động theo interval (30 giây)
await stream.streaming.ping(undefined, 30000);
```

### 6.5. Ví dụ streaming hoàn chỉnh

```typescript
import { Auth, Stream, Timeframe } from '@ssi.developer/ssi-sdk';

async function run() {
  const auth = new Auth({
    clientId: "YOUR_CLIENT_ID",
    apiKey: "YOUR_API_KEY",
    apiSecret: "YOUR_API_SECRET",
  });
  await auth.authenticate("222222");

  const stream = new Stream(auth);
  await stream.streaming.connect();

  stream.streaming.onData = (msg) => console.log('Data:', msg);
  stream.streaming.onTrading = (msg) => console.log('Trading:', msg);

  await stream.streaming.subscribeSymbol(["SSI"]);
  await stream.streaming.subscribeOrderStatus();
  await stream.streaming.ping();

  await stream.streaming.wait();
}
```

---

## 7. Xử lý lỗi

SDK sử dụng hệ thống exception phân cấp:

```typescript
import { SSIError } from '@ssi.developer/ssi-sdk';

try {
  await auth.authenticate("wrong_otp");
} catch (e) {
  if (e instanceof SSIError) {
    console.log(`Lỗi: ${e.message} (code: ${e.code})`);
  }
}
```

**Các exception:**

| Exception | Mô tả |
|-----------|-------|
| `SSIError` | Base exception — có `message`, `code`, `statusCode`, `responseBody`, `headers` |
| `AuthenticationError` | Xác thực thất bại (sai credentials, token hết hạn). Con trực tiếp của `SSIError`, **cùng cấp** với `APIError` (không phải con của `APIError`), nên `catch (e) { if (e instanceof APIError) }` không bắt lỗi xác thực |
| `ForbiddenError` | HTTP 403 trên REST và frame từ chối `{"code":403}` trên stream WebSocket; `statusCode` 403. Con của `AuthenticationError` (code bắt `AuthenticationError` vẫn bắt được; 401 không đổi). Trading WebSocket vẫn ném `TradingWSError` (có `status` 403), không phải `ForbiddenError`. 403 mang mã SmartOTP kết thúc (401113/401115/401116) vẫn là `SmartOTPRejectedError` |
| `APIError` | API trả về lỗi |
| `WebSocketError` | Lỗi kết nối hoặc giao tiếp WebSocket |
| `ValidationError` | Lỗi validate input |
| `RateLimitError` | Vượt quá giới hạn request — có thêm `statusCode`, `retryAfterMs` (millisecond), `limit`, `remaining`, `reset` |
| `ConfigurationError` | Cấu hình sai (option không tồn tại, URL sai scheme) |
| `SmartOTPPendingError` | Smart OTP chưa được duyệt trên thiết bị (HTTP 202 / 401114); con của `AuthenticationError` |
| `SmartOTPRejectedError` | Smart OTP không thể thành công nữa (bị từ chối, hết hạn hoặc transaction không tồn tại); con của `AuthenticationError` |
| `ReauthenticationRequired` | Không refresh được phiên, cần OTP mới; con của `AuthenticationError` |
| `DuplicateRequestError` | HTTP 409: `clientRequestId`/`batchRequestId` đã dùng trong ngày; con của `APIError`. Lệnh gốc có thể vẫn đang sống, SDK không tự gửi lại với id khác |
| `TradingWSError` | Lỗi của trading WebSocket (con của `WebSocketError`) |

`APIError.code` là mã lỗi của server khi body có mã (HTTP status nằm ở `statusCode`); enum `ServerErrorCode` liệt kê các mã này. `responseBody` đã được che thông tin nhạy cảm, nhưng đừng hiển thị nó cho người dùng cuối.

Các method dữ liệu (`getOhlc*`, `getSecuritiesSummary*`, `getMasterData*`, `getCorporateActions*`, `getIndexes*`, `getIndexSummary*`, `getSecuritiesInfo*`) coi body có `code` khác 200/204 (so sau khi cắt khoảng trắng) là lỗi: ném `APIError` kể cả khi `data` có dòng hoặc rỗng (ví dụ `{"code":500}` không data trước đây trả `[]`, nay ném). `{}`, `{"data":null}`, HTTP 204 không body và `{"code":204}` vẫn là danh sách rỗng.

**Sáu mã lỗi thêm ở 3.4.2** (tên theo `msg` tiếng Anh của bảng mã lỗi phía server; nghĩa chưa được BE xác nhận):

| Mã | Tên trong `ServerErrorCode` |
|----|------------------------------|
| 401106 | `REFRESH_TOKEN_WRONG_TYPE` |
| 401107 | `REFRESH_TOKEN_MISSING_JTI` |
| 401108 | `REFRESH_TOKEN_MISSING_KEY_ID` |
| 499 | `REQUEST_CANCELLED` |
| 500100 | `TOKEN_CLIENT_ID_MISMATCH` |
| 500101 | `TOKEN_SCOPES_CLAIM_MISSING` |

Lưu ý: nghĩa của cùng một số mã **khác nhau giữa các API**. 401106-401108 là lỗi refresh token ở route auth refresh (nơi code được phát ra), còn bảng mã của Data.Api/Portal.Api gán cho chúng nghĩa OTP giao dịch không hợp lệ / hết hạn / thiếu device token; 500100 và 500101 là lỗi xác minh token ở luồng cấp token, nhưng `msg_vi` trong bảng mã (và Data.Api/Portal.Api) ghi là lỗi nội bộ trading engine / bộ định tuyến lệnh. 499 trên REST là HTTP 400 kèm `code` 499; trên trading WebSocket thì status của frame là 499. Hãy phân nhánh theo số mã và API, không chỉ theo tên. 401106-401108 thuộc nhóm cần OTP mới (`REFRESH_REAUTH_CODES`); 499 và 5001xx không đổi cách SDK map/retry lỗi. Có 4 cặp mã trùng giá trị: 400104 (`OTP_SEND_FAILED`/`SYMBOL_REQUIRED`), 401105 (`INVALID_API_CREDENTIAL`/`TOKEN_WITHOUT_OTP`), 401114 (`PUSH_APPROVAL_PENDING`/`SMART_OTP_PENDING`), 401013 (`SIGNATURE_MISMATCH`/`SIGNATURE_INVALID`): tra theo số mã chỉ ra tên sau.

---

## 8. Cấu hình nâng cao

### Tuỳ chỉnh retry & rate limit

```typescript
const auth = new Auth({
  clientId: "YOUR_CLIENT_ID",
  apiKey: "YOUR_API_KEY",
  apiSecret: "YOUR_API_SECRET",
  maxRetries: 3,
  retryDelayMs: 1000,
  rateLimitPerSecond: 5,
});
```

### Hành vi rate limit và retry

- **Từ 3.4.2, `GET` được retry tự động theo mặc định** (đổi hành vi mặc định): tối đa `maxGetRetries` = 3 lần (tối đa 4 lần gọi) khi gặp HTTP 502/503/504, lỗi kết nối mạng (không tính lỗi TLS/chứng chỉ) và timeout. Thời gian chờ tăng luỹ thừa từ 0,5 giây có jitter, mỗi lần tối đa 5 giây, tổng tối đa 15 giây; `Retry-After` hợp lệ trên 502/503/504 được tôn trọng đến 10 giây (số giây nguyên hoặc ngày HTTP đúng dạng IMF-fixdate như `Sun, 06 Nov 1994 08:49:37 GMT`; dạng khác bị bỏ qua và dùng backoff thường). Đặt `maxGetRetries: 0` để tắt (tắt luôn retry timeout của `GET`). Không retry: mọi 4xx, 500, 429 (có cách chờ riêng bên dưới), và call bị huỷ. Timeout retry của `GET` dùng chung ngân sách này, nên mặc định giảm từ 5 xuống 3 lần và mỗi lần chờ kẹp 5 giây (trước đây 2, 4, 8, 16, 32 giây). Ứng dụng cần timeout tổng ngắn nên tính tới tối đa 4 lần gọi + 15 giây chờ. Mỗi lần thử lại đều qua rate limiter; log WARNING `GET retry n/N after HTTP 503: waiting X ms`.
- `POST`/`PUT`/`DELETE`/`PATCH` (xác thực, OTP, đặt/sửa/huỷ lệnh, FCO) chỉ gửi **một lần**. Riêng request không phải `GET` mà bạn đặt `retry: true` tường minh (SDK không dùng) vẫn replay timeout như cũ.
- `RequestOptions.signal` (`AbortSignal`, tuỳ chọn) của `RestClient.request` huỷ call và dừng chờ retry của `GET` (lỗi `SSIError` code `ERR_CANCELED`); thời gian chờ sau HTTP 429 không bị ngắt.
- SDK đọc header `X-RateLimit-Limit` / `X-RateLimit-Remaining` của server để giảm tốc (không bao giờ vượt `rateLimitPerSecond`). Gặp HTTP 429 trên `GET` thì chờ theo `Retry-After` (tối đa 3 lần, mỗi lần không quá 30 giây) rồi mới ném `RateLimitError`. Số liệu gần nhất: `auth.restClient.rateLimit`.

### Log DEBUG request/response REST

**Cảnh báo: log DEBUG chứa dữ liệu nghiệp vụ như nội dung lệnh và số dư dù bí mật đã được che; không bật DEBUG ở production và coi log DEBUG là dữ liệu nhạy cảm.**

```typescript
import { Config } from "@ssi.developer/ssi-sdk";

const config = new Config({
  clientId: process.env.SSI_CLIENT_ID ?? "",
  apiKey: process.env.SSI_API_KEY ?? "",
  apiSecret: process.env.SSI_API_SECRET ?? "",
  logLevel: "debug", // chỉ để gỡ lỗi ở môi trường không phải production
});
```

- **Bật**: `logLevel: "debug"` (không phân biệt hoa thường). Mặc định (`INFO`) và các mức khác không in thêm gì và không tốn chi phí che dữ liệu. Chỉ áp dụng cho REST, không áp dụng cho WebSocket. Log ghi qua logger của SDK (stderr).
- **Định dạng**: mỗi lần gọi có một dòng request và một dòng response, mỗi dòng nằm trên đúng một dòng:

  ```
  --> [tag]METHOD /đường-dẫn query="a=b" headers={...} body=... size=N [try=k]
  <-- [tag]METHOD /đường-dẫn status=200 ms=N size=N headers={...} body=... [try=k]
  <-- [tag]METHOD /đường-dẫn error=TênLớpLỗi ms=N [try=k]
  ```

  Dòng ví dụ (giá trị giả):

  ```
  --> POST /api/v3/trading/order query=- headers={"Accept":"application/json","Authorization":"Bearer [redacted]","Content-Type":"application/json","User-Agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36","X-Custom":"[redacted]"} body={"account":"***789","code":"[redacted]","symbol":"VN30F1M","side":"B","price":1250.5,"qty":2} size=92
  <-- POST /api/v3/trading/order status=200 ms=41 size=75 headers={"connection":"keep-alive","content-length":"75","content-type":"application/json","date":"Tue, 06 Jan 2026 03:00:00 GMT","keep-alive":"[redacted]","x-request-id":"req-12345"} body={"code":200,"data":{"account":"***789","orderId":"A1","balance":100000}}
  ```

  `query=-` / `body=-` là không có. `size` là số byte của body gốc, tính trước khi che (không phải của đoạn đã hiển thị). `size=0` khi không có body, và khi body request bị fail closed (`[redacted: unable to log body]`); với body response bị fail closed thì `size` vẫn là số byte thật. `ms` là thời gian từ lúc gửi request. Mã request/trace của server (`x-request-id`, `x-correlation-id`, `x-trace-id`, `traceparent`) được hiện nếu chỉ gồm chữ, số, `.`, `_`, `:`, `-` (tối đa 128 ký tự), không thì là `[redacted]`. Request lỗi mà không có response chỉ hiện tên lớp lỗi. `try=k` xuất hiện từ lần gửi HTTP thứ hai của cùng một lời gọi (retry GET hoặc thử tải lại).
- **Tải file OHLC** (nhiều request cho một lời gọi): mỗi request có một cặp dòng riêng, gắn tag `[seg i/N]` (request liệt kê thứ `i` trên `N`) và `[file k/M]` (file thứ `k` trong `M` file của đoạn đó), kèm `try=k` từ lần thử thứ hai:

  ```
  --> [seg 2/5] GET /api/v3/data/file query="symbol=VN30F1M&timeFrame=1m&fromDate=2025/01/01&toDate=2025/01/31" headers={...} body=- size=0
  <-- [seg 2/5] GET /api/v3/data/file status=200 ms=41 size=122 headers={...} body={"code":200,"files":[{"date":"2025-01-02","dataLink":"[redacted]"}]}
  --> [seg 2/5][file 1/3] GET /api/v3/data/download
  <-- [seg 2/5][file 1/3] GET /api/v3/data/download status=200 ms=830 size=1048576
  ```

  Bước liệt kê (`GET data/file`) in đầy đủ nhưng đã che, `dataLink` che hoàn toàn. Bước tải chỉ in metadata: method, đường dẫn cố định, `status` hoặc `error=`, `ms`, số byte nhận; không in query, header, body, link hay tên file. Request xin link mới cho một file mang tag `[seg][file]` của file đó và `try=`.
- **Quy tắc che** (dấu che luôn là `[redacted]`):
  - Header: chỉ các header trong allowlist hiện giá trị (`content-type`, `content-length`, `accept`, `accept-language`, `user-agent`, `retry-after`, `date`, `connection`, `transfer-encoding`, `content-encoding`, `cache-control`, `x-ratelimit-limit`, `x-ratelimit-remaining`; mỗi giá trị cắt ở 256 ký tự). Header lạ chỉ hiện tên. `Authorization` hiện `Bearer [redacted]` (scheme khác thì `[redacted]`).
  - Che hoàn toàn theo tên khóa (header, query, khóa JSON, `name=value` trong văn bản; không phân biệt hoa thường, bỏ qua dấu câu; khóa CHỨA các từ này cũng bị che): password, secret, token, key (nên `apiKey`, `privateKey` bị che), signature, otp, pin, session, authorization, cookie, `dataLink`, `transactionId`, định danh khách hàng (`idNumber`, `identity`, `idCard`, `passport`, `cccd`, `cmnd`), `clientId`, `deviceId`, `username`, `accountName`. Vì khớp theo chuỗi con nên khóa vô hại như `mapping` (chứa `pin`) cũng bị che.
  - Số tài khoản (`account`, `accountNo`, `accountNumber`, `accountId`, `acctNo`, dạng số nhiều, khóa chứa `custody`, đoạn sau `/account/` trong đường dẫn): giữ 3 ký tự cuối, dạng `***789`; từ 3 ký tự trở xuống che hết. Số tài khoản thấy ở request cũng bị che nếu response nhắc lại.
  - Body của các lời gọi `/api/v3/auth/` (đăng nhập, refresh, OTP), cả request lẫn response: `[redacted: auth body]`.
  - `code` chỉ bị che ở body request của lời gọi `/api/v3/trading/` (ở đó là OTP); ở response `code` là mã trạng thái nên được hiện.
  - Văn bản tự do: `Bearer <giá trị>`, `Basic <giá trị>`, `Authorization: <scheme> <thông tin>`, `name=value` và `"name":"value"` với tên nhạy cảm, query và userinfo của URL, chuỗi dạng JWT, và access token, `apiSecret`, `apiKey`, `privateKey` của chính client ở bất kỳ đâu (kể cả dạng mã hóa URL). Các escape (`%XX`, `+`, `\uXXXX`) được giải mã tối đa 3 tầng trước khi kiểm.
  - Dữ liệu nghiệp vụ KHÔNG bị che: giá, khối lượng, mã chứng khoán, mã lệnh, số dư, nội dung lệnh.
- **Fail closed**: nếu che một trường bị lỗi, mất quá 250 ms cho một dòng, hoặc JSON lồng sâu hơn 64 tầng thì trường đó hiện `[redacted: unable to log body]` (hoặc `... headers]` / `... query]`; đường dẫn hiện `[redacted]`), không bao giờ in nguyên văn. Body lẽ ra là JSON (content-type JSON, hoặc văn bản bắt đầu bằng `{` / `[`) nhưng không parse được cũng bị ẩn hoàn toàn khi chữ và số của nó (kể cả sau khi giải mã) chứa một từ trong danh sách khóa bị che, khi là request `/api/v3/trading/` mà chứa `code`, hoặc khi nhắc tới tài khoản (`account`, `custody`) mà không che được số nào. JSON hỏng khác được in sau khi che như văn bản thường. Vì vậy body `text/plain` như `[INFO] token=abc` bị ẩn hoàn toàn, còn `INFO token=abc ok` hiện `INFO token=[redacted] ok`. Lỗi bên trong phần log không bao giờ đến được lời gọi của bạn.
- **Kích thước**: mỗi trường `query`, `headers`, `body` bị cắt ở 4096 byte SAU khi che, kèm `[truncated N bytes]` (N là số byte bị bỏ). Body trên 4 MiB không được quét: `[body skipped: N bytes]`. Body nhị phân là `[binary N bytes]`, stream là `[stream]`.
- **Giới hạn đã biết** (che dữ liệu là lớp an toàn phụ, không phải bảo đảm tuyệt đối):
  - JSON lồng trong chuỗi qua nhiều tầng escape (từ khoảng 6 tầng) có thể làm lộ giá trị ở query hoặc đường dẫn.
  - Khóa viết bằng escape kép (ví dụ `\\u0074oken`) không được nhận ra là `token` ở body.
  - Cú pháp JSON hỏng ở query, đường dẫn hoặc header (ví dụ `{"token";"V"}`) có thể làm lộ giá trị; ở body thì bị ẩn.
  - `Bearer` hoặc `Basic` đi trước một từ bị che cả trong văn xuôi thông thường: `the Bearer of good news` hiện `the Bearer [redacted] good news`, `Basic usage of the SDK` hiện `Basic [redacted] of the SDK` (che dư, không che thiếu).
  - Body `text/plain` bắt đầu bằng `[` hoặc `{` mà có từ nhạy cảm thì bị ẩn hoàn toàn (xem Fail closed).
  - `Token <giá trị>`, `ApiKey <giá trị>` và `Digest <giá trị>` đứng riêng trong văn bản tự do (cách nhau bằng dấu cách, không có `:` hay `=`) không được che: `Token V` vẫn hiện `Token V`. SDK chỉ nhận ra `Bearer` / `Basic`, `Authorization: <scheme> ...` và dạng `name=value` / `name: value` của tên nhạy cảm.
  - URL xuất hiện trong văn bản vẫn giữ scheme, host và đường dẫn; chỉ query và userinfo bị bỏ (`https://api.example.test/v3/x/y?token=V` hiện `https://api.example.test/v3/x/y?[redacted]`).

---

## 9. Trading WebSocket

Đặt lệnh và truy vấn qua WebSocket giao dịch (`/ws/v3/trading`). `Trading`/`Stream` không tự kết nối tới nó: bạn phải gọi `asyncTradingWs(auth)` một cách tường minh. Import từ entry chính:

```typescript
import { asyncTradingWs } from '@ssi.developer/ssi-sdk';

await auth.ensureAuthenticated(process.env.SSI_OTP);
const ws = await asyncTradingWs(auth);   // kết nối tới Config.tradingWsUrl (wss://)
ws.client.onEvent = (evt) => console.log('event', evt);

await ws.subscribeOrderEvents("1234561");   // đúng 1 tài khoản, không dùng "*"
const ack = await ws.placeOrder("1234561", "SSI", OrderSide.BUY, 100, "25000", OrderType.LO, "my-id-1");
await ws.close();
```

| Nhóm | Method |
|------|--------|
| Lệnh | `placeOrder`, `amendOrder`, `cancelOrder`, `batchNewOrders`, `batchCancelOrders` (trả response thô), `placeBatchOrders(orders)`, `cancelBatchOrders(orders)` (trả `BatchOrderResponse` có kiểu) |
| FCO | `placeFco({ kind, params })`, `cancelFco`, `listFco`, `fcoOrderBook(fcoId, pageIndex?, pageSize?)`, `fcoStatusHistory` |
| Truy vấn | `queryPosition`, `queryMaxBuySell`, `queryAccountBalance`, `queryPpmmrAccount`, `queryOrderBook` |
| Sự kiện | `subscribeOrderEvents`, `subscribePortfolioEvents`, `unsubscribe*Events`, `unsubscribeAllEvents` |
| Sự kiện có ack | `subscribeOrderEventsWithAck(accountNo, options?)`, `subscribePortfolioEventsWithAck(accountNo, options?)` (trả `SubscribeAckResult`) |
| Đóng kết nối | `onClose`, `lastCloseInfo`, `close()` |
| Khác | `command(method, params)` |

Lưu ý:

- Lệnh trả về ack `PD`; kết quả khớp/từ chối đến qua sự kiện lệnh (`client.onEvent`).
- Một lệnh bị timeout **không** được retry tự động: tra sổ lệnh theo `clientRequestId` trước khi gửi lại.
- Chữ ký mặc định `signatureEncoding: "auto"`: ký hex ngay từ frame đầu. Nếu server từ chối chữ ký (401006/401008/401013) thì lệnh lỗi ngay bằng `TradingWSError` giữ nguyên status/mã của server, SDK **không** gửi lại lệnh (ở mọi chế độ, mọi lệnh đặt/sửa/hủy/batch/FCO). `"base64"`/`"hex"` ép đúng encoding đó, cũng không gửi lại. Trước 3.4.2, `"auto"` ký base64 rồi gửi lại một lần bằng hex.
- `placeFco` nhận `{ kind: 'gtd' | 'stop' | 'trailingStop' | 'oco' | 'bullBear', params }` (khác Python, nơi chọn theo class).
- `Config.proxy` không áp dụng cho WebSocket; cần proxy thì truyền `agent` qua option của client.
- `TradingWSResponse.serverProcessingTime` (millisecond, `undefined` khi thiếu) và `receivedTime` chỉ có ở frame trả lời trực tiếp một lệnh, không có ở push, ack subscribe hay frame từ chối.
- Frame broadcast `{channel, topic, data}` đi qua `client.onEvent`; `tradingEventFromFrame(frame)` trả `TradingEvent` (`kind` là `order`, `portfolio` hoặc `unknown`; `data` giữ nguyên) hoặc `null` nếu không phải frame sự kiện. `TradingEvent` (class), `TradingEventKind` và `tradingEventFromFrame` export từ entry chính (có thể dùng `instanceof TradingEvent`). `toString()`/`util.inspect` chỉ in kind vì topic có số tài khoản; đừng log topic/data.
- `onClose` / `lastCloseInfo` của trading WebSocket dùng như ở streaming (mục 6): gọi một lần khi server đóng, code 1006 khi rớt không close frame, KHÔNG gọi khi bạn tự `close()` hoặc khi server từ chối lúc bắt tay (khi đó lỗi là `TradingWSError`, kể cả 403). Lệnh đang chờ khi server đóng socket thất bại bằng `WebSocketError` có đuôi `(code 1008, reason "...")`; lệnh gửi sau khi socket đã đóng vẫn báo `failed to send`.

```typescript
ws.onClose = (info) => console.log('closed', info.code, info.reason);
```

**Batch có kiểu:**

```typescript
const res = await ws.placeBatchOrders([
  { accountNo: "1234561", symbol: "SSI", side: OrderSide.BUY, quantity: 100, price: 25000, orderType: OrderType.LO },
]);
for (const r of res.results) console.log(r.clientRequestId, r.success, r.errorCode);
await ws.cancelBatchOrders([{ accountNo: "1234561", orderId: "ORD123" }]);
```

`results[].success` chỉ `true` khi server gửi boolean `true` (chuỗi `"false"`, số 1, null, thiếu đều là `false`); `result` lạ cho `results` rỗng, không ném. `success: true` chỉ nghĩa server đã nhận lệnh: kết quả cuối từng lệnh nằm ở order events (`subscribeOrderEvents`). `batchNewOrders` / `batchCancelOrders` vẫn trả response thô. Lưu ý: hàm REST `trading.trading.placeBatchOrders` / `cancelBatchOrders` còn dùng cách đọc `success` cũ (`Boolean`), nên ở REST chuỗi `"false"` vẫn thành `true`; giới hạn số lệnh xem `maxBatchOrders` (mục Cấu hình).

**`fcoOrderBook(fcoId, pageIndex?, pageSize?)`:** `pageIndex`/`pageSize` tuỳ chọn (mặc định 1 và 10 như trước); `undefined` hoặc `null` = dùng mặc định (pageIndex 1, pageSize 10, không lỗi); chỉ giá trị khác không phải số nguyên >= 1 mới ném `ValidationError` trước khi gửi. SDK không đặt trần `pageSize` (validator server cũng không có).

**`queryOrderBook(accountNo, query)`:** `query.fromDate` và `query.toDate` (`YYYY/MM/DD`) là BẮT BUỘC, giống validator server (400004 sai định dạng, 400009 from > to): thiếu/null/rỗng/chỉ khoảng trắng ném `ValidationError` ngay, không gửi frame (trước đây nhận lỗi 400004 từ server). `symbol`, `orderStatus`, `pageIndex`, `pageSize` là tuỳ chọn. `listFco` nhận `fromDate`/`toDate` chỉ dạng ngày `YYYY/MM/DD`; giá trị có giờ ném `ValidationError` (lỗi là promise bị reject vì hàm `async`).

**Subscribe chờ ack (`subscribeWithAck`):**

```typescript
const ack = await ws.subscribeOrderEventsWithAck("1234561", { timeoutMs: 5000 });
if (ack.partial) {
  // một phần topic bị từ chối: xem ack.rejected, ví dụ [{ category: 'Denied (account)', count: 1 }]
}
```

`ws.client.subscribeWithAck(channel, topics, { timeoutMs? })` là bản thấp hơn. Kết quả `SubscribeAckResult { method, channel, status, message, subscribed, rejected[], partial, unparsed? }`:

- `status` chỉ là `ok` hoặc `error` (không phân biệt hoa/thường, đã cắt khoảng trắng, trả chữ thường). `error` hoặc giá trị khác (thiếu, rỗng, quá dài, có ký tự điều khiển, `denied`...) ném `TradingWSError` (`errorCode` `SUBSCRIBE_ERROR`); không có ack trong `timeoutMs` (mặc định `requestTimeoutMs`) hoặc kết nối đóng khi đang chờ thì ném `WebSocketError`.
- Ack từ chối một phần vẫn `status: "ok"`: xem `partial` / `rejected`. Các loại: `Invalid`, `Denied (scope)`, `Denied (account)`, `Rejected (subscription limit reached)`. Tên topic (số tài khoản) không nằm trong kết quả, lỗi hay log.
- `message` do SDK dựng từ phần nhận diện được (ví dụ `Subscribed to 2 topic(s). Denied (account): 1 topic(s)`), KHÔNG phải text của server, rỗng nếu không nhận diện được gì; hãy dùng `subscribed`, `rejected`, `partial`. Nếu `ack.unparsed` là `true` thì có phần text không đọc được (đã bỏ vì có thể chứa tên topic): coi kết quả là chưa đầy đủ.
- Các lần gọi `subscribe*WithAck` chạy lần lượt. Hàm `subscribe*` cũ giữ nguyên và không chờ.
- Giới hạn: ack của trading WebSocket không có `id`, chỉ khớp theo method + channel. Nếu một lần `subscribeWithAck` hết thời gian, ack đến muộn của nó có thể bị lần subscribe kế tiếp trên cùng channel nhận nhầm; sau timeout hãy chờ và kiểm lại trạng thái trước khi subscribe lại cùng channel. Phân tích dựa trên text của server nên có thể đổi theo phiên bản server. Ngoài ra (ghi nhận, chưa sửa): frame không có `id` mà có `code` + `msg` bị coi là từ chối và text của nó vào lỗi nguyên văn; close reason (đã làm sạch, tối đa 120 ký tự) có thể xuất hiện trong `WebSocketError` và log.

---

## Tài liệu liên quan

- [API_METHODS.md](API_METHODS.md): danh sách đầy đủ method và tham số.
- [CHANGELOG.md](CHANGELOG.md): thay đổi theo phiên bản (3.3.0 có thay đổi **BREAKING**: `subscribe*`/`unsubscribe*`/`disconnect()` của streaming giờ trả `Promise`; 3.4.2 đổi hành vi mặc định: `GET` tự retry, body có `code` lỗi thì ném `APIError`).
- [AGENT.md](AGENT.md): hướng dẫn cho AI agent và người tích hợp.

---

## API Reference

### Enums

Tất cả enum có thể import từ `@ssi.developer/ssi-sdk`:

```typescript
import { OrderSide, OrderType, OrderStatus, Board, AccountType, Timeframe } from '@ssi.developer/ssi-sdk';
```

#### `OrderSide`

| Giá trị | Value | Mô tả |
|---------|-------|-------|
| `BUY` | `"B"` | Mua |
| `SELL` | `"S"` | Bán |

#### `OrderType`

| Lớp | Giá trị | Mô tả |
|-----|---------|-------|
| `LO` | `"LO"` | Lệnh giới hạn |
| `MTL` | `"MTL"` | Market To Limit |
| `MP` | `"MP"` | Market Price |
| `ATO` | `"ATO"` | At The Open |
| `ATC` | `"ATC"` | At The Close |
| `MOK` | `"MOK"` | Match Or Kill |
| `MAK` | `"MAK"` | Match And Kill |
| `PLO` | `"PLO"` | Post Lunch Order |

#### `OrderStatus`

| Giá trị | Value | Mô tả |
|---------|-------|-------|
| `PENDING` | `"PD"` | Đang chờ |
| `PENDING_APPROVAL` | `"WA"` | Chờ duyệt |
| `READY` | `"RS"` | Sẵn sàng |
| `SENT` | `"SD"` | Đã gửi |
| `QUEUED` | `"QU"` | Đã xếp hàng |
| `FILLED` | `"FF"` | Khớp toàn bộ |
| `PARTIAL_FILLED` | `"PF"` | Khớp một phần |
| `PARTIAL_CANCELLED` | `"FFPC"` | Khớp một phần + huỷ phần còn lại |
| `PENDING_MODIFY` | `"WM"` | Chờ sửa |
| `PENDING_CANCEL` | `"WC"` | Chờ huỷ |
| `CANCELLED` | `"CL"` | Đã huỷ |
| `REJECTED` | `"RJ"` | Bị từ chối |
| `EXPIRED` | `"EX"` | Hết hạn |
| `PRE_SESSION` | `"IAV"` | Phiên trước |

#### `Board`

| Giá trị | Value | Mô tả |
|---------|-------|-------|
| `HOSE` | `"HOSE"` | Sàn HOSE |
| `HNX` | `"HNX"` | Sàn HNX |
| `UPCOM` | `"UPCOM"` | Sàn UPCOM |

#### `AccountType`

| Giá trị | Value | Mô tả |
|---------|-------|-------|
| `EQUITY` | `"Cash"` | Tài khoản cơ sở |
| `EQUITY_MARGIN` | `"Margin"` | Tài khoản ký quỹ |
| `DERIVATIVE` | `"Derivative"` | Tài khoản phái sinh |

#### `Timeframe`

| Giá trị | Value | Mô tả |
|---------|-------|-------|
| `MINUTE_1` | `"1m"` | 1 phút |
| `MINUTE_3` | `"3m"` | 3 phút |
| `MINUTE_5` | `"5m"` | 5 phút |
| `MINUTE_15` | `"15m"` | 15 phút |
| `HOUR_1` | `"1h"` | 1 giờ |
| `DAY_1` | `"1d"` | 1 ngày |
| `WEEK_1` | `"1w"` | 1 tuần |
| `MONTH_1` | `"1M"` | 1 tháng |

---

### Models / Types

Các kiểu dữ liệu (Interfaces/Types) có thể import từ `@ssi.developer/ssi-sdk`:

#### Authentication

**`Token`** — Kết quả xác thực

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accessToken` | `string` | Token truy cập |
| `tokenType` | `string` | Loại token (thường là `"Bearer"`) |
| `expiresAt` | `number` | Thời điểm hết hạn (timestamp giây) |
| `refreshToken` | `string` | Token làm mới |
| `refreshExpiresAt` | `number` | Thời điểm refresh token hết hạn |

#### Account

**`Account`** — Thông tin tài khoản

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `accountType` | `AccountType` | Loại tài khoản |

#### Market Data

**`OHLCData`** — Dữ liệu nến OHLC

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `symbol` | `string` | Mã chứng khoán |
| `tradingDate` | `string` | Ngày giao dịch |
| `openPrice` | `number` | Giá mở cửa |
| `highPrice` | `number` | Giá cao nhất |
| `lowPrice` | `number` | Giá thấp nhất |
| `closePrice` | `number` | Giá đóng cửa |
| `volume` | `number` | Khối lượng |
| `value` | `number` | Giá trị giao dịch |

**`MarketIndexes`** — Thông tin chỉ số

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `index` | `string` | Mã chỉ số |
| `indexName` | `string` | Tên chỉ số |
| `board` | `Board` | Sàn |

**`MarketIndexSummary`** — Tổng hợp chỉ số

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `index` | `string` | Mã chỉ số |
| `board` | `string` | Sàn |
| `tradingDate` | `string` | Ngày giao dịch |
| `indexValue` | `number` | Giá trị chỉ số |
| `indexChange` | `number` | Thay đổi giá |
| `indexChangePercent` | `number` | Thay đổi giá (%) |
| `totalTrade` | `number` | Tổng KL giao dịch |
| `totalTradeValue` | `number` | Tổng giá trị giao dịch |
| `totalMatch` | `number` | Tổng KL khớp lệnh |
| `totalMatchValue` | `number` | Tổng giá trị khớp lệnh |
| `totalDeal` | `number` | Tổng KL thoả thuận |
| `totalDealValue` | `number` | Tổng giá trị thoả thuận |
| `totalAdvanceStock` | `number` | Số mã tăng |
| `totalDeclineStock` | `number` | Số mã giảm |
| `totalSteadyStock` | `number` | Số mã đứng |
| `totalCeilingStock` | `number` | Số mã trần |
| `totalFloorStock` | `number` | Số mã sàn |
| `totalPropBuy` | `number` | KL mua tự doanh |
| `totalPropBuyValue` | `number` | Giá trị mua tự doanh |
| `totalPropSell` | `number` | KL bán tự doanh |
| `totalPropSellValue` | `number` | Giá trị bán tự doanh |

**`SecuritiesInfo`** — Thông tin chứng khoán

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `symbol` | `string` | Mã chứng khoán |
| `board` | `Board` | Sàn |
| `index` | `string` | Chỉ số |
| `symbolNameVi` | `string` | Tên tiếng Việt |
| `symbolNameEn` | `string` | Tên tiếng Anh |
| `lotSize` | `number` | Lô giao dịch |
| `maturityDate` | `string` | Ngày đáo hạn |
| `firstTradingDate` | `string` | Ngày giao dịch đầu tiên |
| `lastTradingDate` | `string` | Ngày giao dịch cuối cùng |
| `cwUnderlyingSymbol` | `string` | Mã CK cơ sở (CW) |
| `cwExercisePrice` | `number` | Giá thực hiện (CW) |
| `cwExecutionRatio` | `number` | Tỷ lệ chuyển đổi (CW) |
| `listedShares` | `number` | Số CP niêm yết |
| `icbCode` | `string` | Mã ngành ICB |
| `icbName` | `string` | Tên ngành ICB |
| `iIndex` | `number` | Chỉ số I |
| `iNav` | `number` | NAV (ETF) |
| `openInterest` | `number` | Khối lượng mở (phái sinh) |
| `settlementPrice` | `number` | Giá thanh toán (phái sinh) |

**`SecuritiesSummary`** — Tổng hợp chứng khoán

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `symbol` | `string` | Mã chứng khoán |
| `tradingDate` | `string` | Ngày giao dịch |
| `priceChange` | `number` | Thay đổi giá |
| `priceChangePercent` | `number` | Thay đổi giá (%) |
| `openPrice` | `number` | Giá mở cửa |
| `highPrice` | `number` | Giá cao nhất |
| `lowPrice` | `number` | Giá thấp nhất |
| `closePrice` | `number` | Giá đóng cửa |
| `averagePrice` | `number` | Giá trung bình |
| `totalMatch` | `number` | Tổng KL khớp |
| `totalMatchValue` | `number` | Tổng giá trị khớp |
| `totalBuy` | `number` | Tổng KL mua |
| `totalTradeBuy` | `number` | Giá trị mua |
| `totalSell` | `number` | Tổng KL bán |
| `totalTradeSell` | `number` | Giá trị bán |
| `totalForeignBuy` | `number` | KL mua khối ngoại |
| `totalForeignBuyValue` | `number` | GT mua khối ngoại |
| `totalForeignSell` | `number` | KL bán khối ngoại |
| `totalForeignSellValue` | `number` | GT bán khối ngoại |
| `remainForeignRoom` | `number` | Room ngoại còn lại |
| `totalForeignRoom` | `number` | Tổng room ngoại |
| `totalDeal` | `number` | KL giao dịch thỏa thuận |
| `totalDealValue` | `number` | GT giao dịch thỏa thuận |
| `openInterest` | `number` | Khối lượng mở (phái sinh) |
| `settlementPrice` | `number` | Giá thanh toán (phái sinh) |

#### Portfolio

**`EquityAccountBalance`** — Số dư tài khoản cơ sở

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `accountBalance` | `number` | Số dư tài khoản |
| `totalDebt` | `number` | Tổng nợ |
| `interestLoan` | `number` | Lãi vay |
| `overdueFeeLoan` | `number` | Phí vay quá hạn |
| `withdrawable` | `number` | Tiền rút được |
| `onHoldCash` | `number` | Tiền tạm giữ |
| `sellUnmatched` | `number` | Bán chưa khớp |
| `sellT0` / `sellT1` / `sellT2` | `number` | Tiền bán chờ về T+0/T+1/T+2 |
| `buyUnmatched` | `number` | Mua chưa khớp |
| `buyT0` / `buyT1` / `buyT2` | `number` | Tiền mua chờ khớp T+0/T+1/T+2 |
| `advanceCashT0` / `advanceCashT1` | `number` | Ứng trước T+0/T+1 |
| `holdSubscription` | `number` | Giữ đăng ký quyền mua |
| `dividend` | `number` | Cổ tức chờ về/đã ghi nhận |

**`DerivativeAccountBalance`** — Số dư tài khoản phái sinh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `accountBalance` | `number` | Số dư tài khoản |
| `fee` / `commission` / `interest` | `number` | Phí / Hoa hồng / Lãi |
| `extInterest` | `number` | Lãi ngoài |
| `loan` | `number` | Khoản vay |
| `deliveryAmount` | `number` | Giá trị chuyển giao |
| `floatingPL` / `tradingPL` / `totalPL` | `number` | Lãi lỗ trạng thái / Lãi lỗ thực tế / Tổng lãi lỗ |
| `withdrawable` | `number` | Số tiền rút được |
| `cashSSI` / `cashVSDC` | `number` | Tiền tại SSI / Tiền tại VSDC |
| `validNonCashSSI` / `validNonCashVSDC` | `number` | Tài sản phi tiền mặt hợp lệ tại SSI / VSDC |
| `cashWithdrawableSSI` / `cashWithdrawableVSDC` | `number` | Tiền rút được tại SSI / VSDC |

**`EquityPosition`** — Vị thế cơ sở

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `symbol` | `string` | Mã chứng khoán |
| `quantity` | `number` | Tổng số lượng |
| `sellableQuantity` | `number` | Số lượng bán được |
| `costPrice` | `number` | Giá vốn |
| `blockQuantity` | `number` | SL phong toả |
| `dividendQuantity` | `number` | SL cổ tức |
| `buyingQuantity` / `boughtQuantity` | `number` | SL chờ mua / đã mua |
| `sellingQuantity` / `soldQuantity` | `number` | SL chờ bán / đã bán |
| `t1SellQuantity` / `t2SellQuantity` | `number` | SL bán T+1/T+2 |
| `t1BuyQuantity` / `t2BuyQuantity` | `number` | SL mua về T+1/T+2 (server trả `t1BuyQuantity`/`t2BuyQuantity`) |
| `mortgageQuantity` | `number` | SL cầm cố |
| `restrictedQuantity` | `number` | SL hạn chế chuyển nhượng |

**`DerivativePosition`** — Vị thế phái sinh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `symbol` | `string` | Mã hợp đồng |
| `long` / `short` / `net` | `number` | Vị thế mua / bán / ròng |
| `bidAvgPrice` / `askAvgPrice` | `number` | Giá trung bình mua / bán |
| `tradePrice` | `number` | Giá giao dịch |
| `floatingPL` / `tradingPL` | `number` | Lãi lỗ trạng thái / Lãi lỗ thực tế |

**`Order`** — Thông tin lệnh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `clientRequestId` | `string` | ID yêu cầu client |
| `orderId` | `string` | ID lệnh hệ thống |
| `symbol` | `string` | Mã chứng khoán |
| `side` | `OrderSide` | Mua/Bán |
| `orderType` | `OrderType` | Loại lệnh |
| `price` / `avgPrice` | `number` | Giá đặt / Giá trung bình khớp |
| `quantity` | `number` | SL đặt |
| `osQuantity` | `number` | SL chờ |
| `filledQuantity` | `number` | SL đã khớp |
| `cancelQuantity` | `number` | SL đã huỷ |
| `status` | `OrderStatus` | Trạng thái lệnh |
| `inputTime` / `modifyTime` | `string` | Thời gian đặt / sửa |
| `message` | `string` | Thông báo / Lý do lỗi |

#### Trading

**`PlaceOrderResponse`** — Kết quả đặt lệnh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `orderId` | `string` | ID lệnh |
| `clientRequestId` | `string` | ID yêu cầu client |
| `status` | `OrderStatus` | Trạng thái |

**`ModifyOrderResponse`** — Kết quả sửa lệnh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `clientModifyId` | `string` | ID yêu cầu sửa |
| `orderId` | `string` | ID lệnh |
| `clientRequestId` | `string` | ID yêu cầu gốc |
| `status` | `OrderStatus` | Trạng thái |

**`CancelOrderResponse`** — Kết quả huỷ lệnh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `clientCancelId` | `string` | ID yêu cầu huỷ |
| `orderId` | `string` | ID lệnh |
| `clientRequestId` | `string` | ID yêu cầu gốc |
| `status` | `OrderStatus` | Trạng thái |

**`MaxBuySellResponse`** — Sức mua/bán tối đa

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `accountNo` | `string` | Số tài khoản |
| `symbol` | `string` | Mã chứng khoán |
| `maxBuyQuantity` | `number` | SL mua tối đa |
| `maxSellQuantity` | `number` | SL bán tối đa |
| `marginRatio` | `string` | Tỷ lệ ký quỹ |
| `purchasePower` | `string` | Sức mua |

#### Streaming Messages

**`TradeMessage`** — Dữ liệu khớp lệnh

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"trade"` | Loại message |
| `tradingTime` | `string` | Thời gian khớp |
| `symbol` | `string` | Mã CK |
| `price` | `number` | Giá khớp |
| `quantity` | `number` | KL khớp |
| `side` | `string` | Bên mua/bán (`"B"`, `"S"`, `"U"`) |
| `totalVolume` | `number` | Tổng khối lượng khớp |

**`IntervalMessage`** — Dữ liệu OHLCV theo interval

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"trade"` | Loại message |
| `intervalTime` | `string` | Thời gian interval |
| `tradingTime` | `string` | Thời gian giao dịch |
| `symbol` | `string` | Mã CK |
| `open` / `high` / `low` / `close` | `number` | Giá OHLC |
| `volume` | `number` | Khối lượng |

**`QuoteMessage`** — Dữ liệu giá bid/ask

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"quote"` | Loại message |
| `tradingTime` | `string` | Thời gian |
| `symbol` | `string` | Mã CK |
| `bidPrices` / `bidVolumes` | `number[]` | Giá/KL bid |
| `askPrices` / `askVolumes` | `number[]` | Giá/KL ask |

**`ForeignRoomMessage`** — Room nước ngoài

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"room"` | Loại message |
| `tradingTime` | `string` | Thời gian |
| `symbol` | `string` | Mã CK |
| `totalRoom` / `currentRoom` | `number` | Tổng room / Room còn lại |
| `buyQuantity` / `buyValue` | `number` | KL/Giá trị mua nước ngoài |
| `sellQuantity` / `sellValue` | `number` | KL/Giá trị bán nước ngoài |

**`PutMessage`** — Thoả thuận

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"put"` | Loại message |
| `tradingTime` | `string` | Thời gian |
| `symbol` | `string` | Mã CK |
| `price` | `number` | Giá thoả thuận |
| `quantity` | `number` | KL thoả thuận |
| `totalQuantity` / `totalValue` | `number` | Tổng KL / Tổng giá trị |

**`OddLotMessage`** — Lô lẻ

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"oddlot"` | Loại message |
| `tradingTime` | `string` | Thời gian |
| `symbol` | `string` | Mã CK |
| `price` | `number` | Giá |
| `quantity` | `number` | Khối lượng |
| `bidPrices` / `bidVolumes` | `number[]` | Giá/KL bid |
| `askPrices` / `askVolumes` | `number[]` | Giá/KL ask |

**`MarketStatusMessage`** — Trạng thái thị trường

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"market"` | Loại message |
| `market` | `string` | Thị trường |
| `status` | `string` | Trạng thái |
| `tradingDate` | `string` | Ngày giao dịch |

**`OrderStatusMessage`** — Trạng thái lệnh (streaming)

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"orderEvent"` | Loại message |
| `accountNo` | `string` | Số tài khoản |
| `clientRequestId` / `orderId` | `string` | ID yêu cầu / ID lệnh |
| `symbol` | `string` | Mã CK |
| `side` | `OrderSide` | Mua/Bán |
| `orderType` | `OrderType` | Loại lệnh |
| `price` | `number` | Giá đặt |
| `quantity` / `osQuantity` / `filledQuantity` / `cancelQuantity` | `number` | SL đặt / chờ / khớp / huỷ |
| `status` | `OrderStatus` | Trạng thái |
| `inputTime` / `modifyTime` | `string` | Thời gian đặt / sửa |
| `message` | `string` | Thông báo / Lý do lỗi |

**`PortfolioMessage`** — Thay đổi danh mục (streaming)

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `type` | `"clientPortfolioEvent"` | Loại message |
| `accountNo` | `string` | Số tài khoản |
| `totalAsset` | `number` | Tổng tài sản |
| `cashBalance` | `number` | Số dư tiền mặt |
| `stockValue` | `number` | Giá trị chứng khoán |
| `notifyId` | `string` | Mã thông báo (`""` khi thiếu/null; giá trị 0 ra `"0"`) |
| `connectionId` | `string` | Mã connection (`""` khi thiếu/null) |
| `floatingPL` | `number?` | Lãi/lỗ tạm tính (tên wire). Cùng giá trị với `floatingPl` đã deprecated |
| `tradingPL` | `number?` | Lãi/lỗ giao dịch (tên wire). Cùng giá trị với `tradingPl` đã deprecated |

`PortfolioMessage.floatingPl` / `tradingPl` deprecated: dùng `floatingPL` / `tradingPL` (cả hai cùng tồn tại, cùng giá trị).

**Ghi chú các message streaming khác (3.4.2):**

- `OrderStatusMessage.notifyId` / `OrderMatchMessage.notifyId` là `"0"` khi server gửi 0 (trước đây `""`); null/thiếu vẫn `""`. Với boolean, `NaN`, `Infinity`, object, mảng thì `notifyId` (order, match, portfolio) là `""`.
- `notifyId` là số nguyên 64-bit lớn hơn 2^53 sẽ mất độ chính xác vì frame được giải mã bằng `JSON.parse` trước khi vào model; chỉ `notifyId` đã đến dưới dạng chuỗi (hoặc `bigint`) mới giữ nguyên. Đây là hạn chế đã biết, chưa sửa.
- `OrderStatusMessage.errorCode` luôn là `""` (server chưa điền); lý do từ chối đọc ở `rejectReason` / `errorMessage`. `OrderStatusMessage.message` luôn là `rejectReason`.
- `IntervalMessage.intervalTime` / `tradingTime` (wire `st` / `t`) là text `yyyy/MM/dd HH:mm:ss`, không kèm timezone (timezone chưa xác nhận). `IntervalMessage.type` luôn là `trade`, kể cả nến chỉ số.
- `StreamingType.FCO_ORDER` (`'fcoEvent'`) là giá trị enum cho sự kiện cập nhật lệnh điều kiện FCO.

**`HeartbeatMessage`** — Heartbeat

| Trường | Kiểu | Mô tả |
|--------|------|-------|
| `method` | `string` | Method |
| `channel` | `StreamingChannel` | Channel |
| `status` | `string` | Trạng thái |
| `message` | `string` | Thông báo |

---

## Giấy phép

MIT License. Bản quyền thuộc về SSI Securities Corporation.
