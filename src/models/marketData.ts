import { DEFAULT_PAGE, DEFAULT_SIZE } from '../constants.js';
import { Board } from '../enums/marketData.js';
import { Timeframe } from '../enums/timeframe.js';
import { Dict, fromValue, toFloat, toInt, toNumber, toOptFloat, toOptInt } from '../utils/converter.js';

/** Parse a board leniently: known value -> `Board`, unknown -> raw string, empty -> undefined. */
export function toBoard(raw: unknown): Board | string | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  return fromValue(Board, raw) ?? String(raw);
}

/** Map the server's empty-string "no value" marker to undefined. */
export function blankToUndefined<T>(value: T | null | undefined | ''): T | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  return value as T;
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function optText(value: unknown): string | undefined {
  const v = blankToUndefined(value);
  return v === undefined ? undefined : String(v);
}

/**
 * The text of a price/value field exactly as the server sent it: a string is kept as is (not
 * trimmed or parsed); a finite JSON number becomes its decimal text without an exponent (digits
 * that `JSON.parse` already rounded cannot be recovered); null, missing and anything else give `""`.
 */
function rawText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const text = String(value);
  if (!/e/i.test(text)) return text;
  if (Number.isInteger(value)) return BigInt(value).toString();
  return value.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
}

// ---------------------------------------------------------------------------
// OHLC
// ---------------------------------------------------------------------------
export interface OHLCRequest {
  symbol: string;
  from: string;
  to: string;
  timeFrame: Timeframe;
  pageIndex?: number;
  pageSize?: number;
}

/** Build the OHLC query params. */
export function ohlcRequestToParams(req: {
  symbol: string;
  from: string;
  to: string;
  timeFrame: Timeframe;
  pageIndex?: number;
  pageSize?: number;
}): Dict {
  return {
    symbol: req.symbol,
    from: req.from,
    to: req.to,
    timeFrame: req.timeFrame,
    pageIndex: req.pageIndex ?? DEFAULT_PAGE,
    pageSize: req.pageSize ?? DEFAULT_SIZE,
  };
}

export interface OHLCData {
  symbol: string;
  /** Trading date as the server formats it (varies by endpoint; see `parseDate`). */
  tradingDate: string;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  closePrice: number;
  volume: number;
  value: number;
  /**
   * Raw text companions of the price/value fields above, exactly as the server sent them (a JSON
   * number is converted to its text). `""` when the field is missing or null. Use these (or a decimal
   * library) when you need exact decimal precision: the `number` fields are approximate.
   * Always set by the SDK; optional only so that user-built literals of this type keep compiling.
   */
  /** Text of the server's `open`. */
  openPriceRaw?: string;
  /** Text of the server's `high`. */
  highPriceRaw?: string;
  /** Text of the server's `low`. */
  lowPriceRaw?: string;
  /** Text of the server's `close`. */
  closePriceRaw?: string;
  /** Text of the server's `volume`. */
  volumeRaw?: string;
  /** Text of the server's `value`. */
  valueRaw?: string;
}

/**
 * One OHLC Parquet file written by `downloadOhlcBy*` / `downloadOhlcDailyHistory`. It never holds
 * the download link, a token or any server header.
 *
 * The file is returned as the server made it: it covers a whole week (1m) or month (15m), or the
 * whole history (1d), so it can hold rows outside the range you asked for. The SDK does not read
 * Parquet; filter the rows yourself using `periodStart` / `periodEnd` as a guide.
 */
export interface OhlcFile {
  /** Absolute path of the file (canonical, inside `destDir`). */
  path: string;
  /** Upper-case symbol. */
  symbol: string;
  /** `1m`, `15m`, or `1d` for the daily history. */
  timeframe: Timeframe;
  /** First day the FILE covers as `YYYY-MM-DD` (1m: Monday of the week, 15m: day 01); null for 1d. */
  periodStart: string | null;
  /** Last day the FILE covers as `YYYY-MM-DD` (1m: Sunday, 15m: last day of the month); null for 1d. */
  periodEnd: string | null;
  /** Bytes written (or the size of the file already on disk when `alreadyExisted`). */
  sizeBytes: number;
  /** true when the file was already there and `overwrite` was false, so nothing was downloaded. */
  alreadyExisted: boolean;
}

/** Options of the OHLC file download methods. Every field is optional. */
export interface OhlcDownloadOptions {
  /** Replace a file that already exists (default false: keep it and report `alreadyExisted`). */
  overwrite?: boolean;
  /** Cancel the whole call. Temporary files are removed. */
  signal?: AbortSignal;
  /** Largest file accepted, in bytes (integer > 0, default 2 GiB). */
  maxFileBytes?: number;
  /** Most `data/file` requests needed to cover the requested range (integer > 0, default 60); a larger range is rejected before any request. Requests for a fresh link on retry are not counted. */
  maxRequests?: number;
  /** Total time allowed per file in ms, retries included (integer > 0, default 30 minutes). */
  fileTimeoutMs?: number;
}

export function ohlcFromList(data: Dict[]): OHLCData[] {
  return data.map((item) => ({
    symbol: text(item.symbol),
    tradingDate: text(item.tradingDate),
    openPrice: toNumber(item.open),
    highPrice: toNumber(item.high),
    lowPrice: toNumber(item.low),
    closePrice: toNumber(item.close),
    volume: toInt(item.volume),
    value: toNumber(item.value),
    openPriceRaw: rawText(item.open),
    highPriceRaw: rawText(item.high),
    lowPriceRaw: rawText(item.low),
    closePriceRaw: rawText(item.close),
    volumeRaw: rawText(item.volume),
    valueRaw: rawText(item.value),
  }));
}

// ---------------------------------------------------------------------------
// Market Indexes
// ---------------------------------------------------------------------------
export interface MarketIndexes {
  index: string;
  indexName: string;
  /** A `Board`, or the raw string for a board this SDK does not know. */
  board?: Board | string;
  /** The board exactly as the server sent it. */
  boardRaw?: string;
}

export function marketIndexesFromList(data: Dict[]): MarketIndexes[] {
  return data.map((item) => ({
    index: text(item.index),
    indexName: text(item.indexName),
    board: toBoard(item.board),
    boardRaw: optText(item.board),
  }));
}

export interface MarketIndexSummary {
  tradingDate: string;
  totalTrade: number;
  totalTradeValue: number;
  totalMatch: number;
  totalMatchValue: number;
  totalDeal: number;
  totalDealValue: number;
  indexChange: number;
  indexChangePercent: number;
  indexValue: number;
  totalAdvanceStock: number;
  totalDeclineStock: number;
  totalSteadyStock: number;
  totalCeilingStock: number;
  totalFloorStock: number;
  totalPropBuy: number;
  totalPropBuyValue: number;
  totalPropSell: number;
  totalPropSellValue: number;
  /** Foreign buy volume; undefined when the server omits it. */
  totalBuyForeign?: number;
  totalBuyForeignValue?: number;
  /** Foreign sell volume; undefined when the server omits it. */
  totalSellForeign?: number;
  totalSellForeignValue?: number;
  netPurchasesForeignVolume?: number;
  netPurchasesForeignValue?: number;
  /**
   * Raw text companions of the price/value fields above, exactly as the server sent them (a JSON
   * number is converted to its text). `""` when the field is missing or null. Use these (or a decimal
   * library) when you need exact decimal precision: the `number` fields are approximate.
   * Always set by the SDK; optional only so that user-built literals of this type keep compiling.
   */
  /** Text of the server's `totalTradeValue`. */
  totalTradeValueRaw?: string;
  /** Text of the server's `totalMatchValue`. */
  totalMatchValueRaw?: string;
  /** Text of the server's `totalDealValue`. */
  totalDealValueRaw?: string;
  /** Text of the server's `indexChange`. */
  indexChangeRaw?: string;
  /** Text of the server's `indexChangePercentage`. */
  indexChangePercentRaw?: string;
  /** Text of the server's `indexValue`. */
  indexValueRaw?: string;
  /** Text of the server's `totalPropBuyValue`. */
  totalPropBuyValueRaw?: string;
  /** Text of the server's `totalPropSellValue`. */
  totalPropSellValueRaw?: string;
  /** Text of the server's `totalBuyForeign`. */
  totalBuyForeignRaw?: string;
  /** Text of the server's `totalBuyForeignValue`. */
  totalBuyForeignValueRaw?: string;
  /** Text of the server's `totalSellForeign`. */
  totalSellForeignRaw?: string;
  /** Text of the server's `totalSellForeignValue`. */
  totalSellForeignValueRaw?: string;
  /** Text of the server's `netPurchasesForeignVolume`. */
  netPurchasesForeignVolumeRaw?: string;
  /** Text of the server's `netPurchasesForeignValue`. */
  netPurchasesForeignValueRaw?: string;
}

export function marketIndexSummaryFromList(data: Dict[]): MarketIndexSummary[] {
  return data.map((item) => ({
    tradingDate: text(item.tradingDate),
    totalTrade: toInt(item.totalTrade),
    totalTradeValue: toFloat(item.totalTradeValue),
    totalMatch: toInt(item.totalMatch),
    totalMatchValue: toFloat(item.totalMatchValue),
    totalDeal: toInt(item.totalDeal),
    totalDealValue: toFloat(item.totalDealValue),
    indexChange: toFloat(item.indexChange),
    indexChangePercent: toFloat(item.indexChangePercentage),
    indexValue: toFloat(item.indexValue),
    totalAdvanceStock: toInt(item.totalAdvanceStock),
    totalDeclineStock: toInt(item.totalDeclineStock),
    totalSteadyStock: toInt(item.totalNoChangeStock),
    totalCeilingStock: toInt(item.totalCeilingStock),
    totalFloorStock: toInt(item.totalFloorStock),
    totalPropBuy: toInt(item.totalPropBuy),
    totalPropBuyValue: toFloat(item.totalPropBuyValue),
    totalPropSell: toInt(item.totalPropSell),
    totalPropSellValue: toFloat(item.totalPropSellValue),
    totalBuyForeign: toOptFloat(item.totalBuyForeign),
    totalBuyForeignValue: toOptFloat(item.totalBuyForeignValue),
    totalSellForeign: toOptFloat(item.totalSellForeign),
    totalSellForeignValue: toOptFloat(item.totalSellForeignValue),
    netPurchasesForeignVolume: toOptFloat(item.netPurchasesForeignVolume),
    netPurchasesForeignValue: toOptFloat(item.netPurchasesForeignValue),
    totalTradeValueRaw: rawText(item.totalTradeValue),
    totalMatchValueRaw: rawText(item.totalMatchValue),
    totalDealValueRaw: rawText(item.totalDealValue),
    indexChangeRaw: rawText(item.indexChange),
    indexChangePercentRaw: rawText(item.indexChangePercentage),
    indexValueRaw: rawText(item.indexValue),
    totalPropBuyValueRaw: rawText(item.totalPropBuyValue),
    totalPropSellValueRaw: rawText(item.totalPropSellValue),
    totalBuyForeignRaw: rawText(item.totalBuyForeign),
    totalBuyForeignValueRaw: rawText(item.totalBuyForeignValue),
    totalSellForeignRaw: rawText(item.totalSellForeign),
    totalSellForeignValueRaw: rawText(item.totalSellForeignValue),
    netPurchasesForeignVolumeRaw: rawText(item.netPurchasesForeignVolume),
    netPurchasesForeignValueRaw: rawText(item.netPurchasesForeignValue),
  }));
}

// ---------------------------------------------------------------------------
// Securities
// ---------------------------------------------------------------------------
export interface SecuritiesInfo {
  symbol: string;
  board?: Board | string;
  /**
   * @deprecated The server does not send this field (it sends `iIndex`, a different value), so it
   * is always `undefined`. Kept for compatibility; it will be removed in a major version.
   */
  index?: string;
  symbolNameVi?: string;
  symbolNameEn?: string;
  lotSize?: number;
  maturityDate?: string;
  firstTradingDate?: string;
  lastTradingDate?: string;
  cwUnderlyingSymbol?: string;
  cwExercisePrice?: number;
  cwExecutionRatio?: number;
  listedShares?: number;
  icbCode?: string;
  icbName?: string;
  iIndex?: number;
  iNav?: number;
  openInterest?: number;
  settlementPrice?: number;
  /** Security type code. */
  stockType?: string;
  /**
   * Raw text companions of the price/value fields above, exactly as the server sent them (a JSON
   * number is converted to its text). `""` when the field is missing or null. Use these (or a decimal
   * library) when you need exact decimal precision: the `number` fields are approximate.
   * Always set by the SDK; optional only so that user-built literals of this type keep compiling.
   */
  /** Text of the server's `cwExercisePrice`. */
  cwExercisePriceRaw?: string;
  /** Text of the server's `cwExecutionRatio`. */
  cwExecutionRatioRaw?: string;
  /** Text of the server's `iIndex`. */
  iIndexRaw?: string;
  /** Text of the server's `iNav`. */
  iNavRaw?: string;
  /** Text of the server's `openInterest`. */
  openInterestRaw?: string;
  /** Text of the server's `settlementPrice`. */
  settlementPriceRaw?: string;
}

/**
 * Build securities info from server items. A numeric field the server omits or leaves empty is
 * undefined (not 0), and an empty date/string is undefined.
 */
export function securitiesInfoFromList(data: Dict[]): SecuritiesInfo[] {
  return data.map((item) => ({
    symbol: text(item.symbol),
    board: toBoard(item.board),
    index: item.index === null || item.index === undefined ? undefined : String(item.index),
    symbolNameVi:
      item.symbolNameVi === null || item.symbolNameVi === undefined
        ? undefined
        : String(item.symbolNameVi),
    symbolNameEn:
      item.symbolNameEn === null || item.symbolNameEn === undefined
        ? undefined
        : String(item.symbolNameEn),
    lotSize: toOptInt(item.lotSize),
    maturityDate: optText(item.maturityDate),
    firstTradingDate: optText(item.firstTradingDate),
    lastTradingDate: optText(item.lastTradingDate),
    cwUnderlyingSymbol: optText(item.cwUnderlyingSymbol),
    cwExercisePrice: toOptFloat(item.cwExercisePrice),
    cwExecutionRatio: toOptFloat(item.cwExecutionRatio),
    listedShares: toOptInt(item.listedShare),
    icbCode: optText(item.icbCode),
    icbName: optText(item.icbName),
    iIndex: toOptFloat(item.iIndex),
    iNav: toOptFloat(item.iNav),
    openInterest: toOptFloat(item.openInterest),
    settlementPrice: toOptFloat(item.settlementPrice),
    stockType: optText(item.stockType),
    cwExercisePriceRaw: rawText(item.cwExercisePrice),
    cwExecutionRatioRaw: rawText(item.cwExecutionRatio),
    iIndexRaw: rawText(item.iIndex),
    iNavRaw: rawText(item.iNav),
    openInterestRaw: rawText(item.openInterest),
    settlementPriceRaw: rawText(item.settlementPrice),
  }));
}

export interface SecuritiesSummary {
  symbol: string;
  tradingDate: string;
  priceChange: number;
  priceChangePercent: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  closePrice: number;
  averagePrice: number;
  totalMatch: number;
  totalMatchValue: number;
  totalBuy: number;
  totalTradeBuy: number;
  totalSell: number;
  totalTradeSell: number;
  totalForeignBuy: number;
  totalForeignBuyValue: number;
  totalForeignSell: number;
  totalForeignSellValue: number;
  remainForeignRoom: number;
  totalForeignRoom: number;
  totalDeal: number;
  totalDealValue: number;
  openInterest: number;
  settlementPrice: number;
  /**
   * @deprecated The server does not send this field in `securitiesSummary`, so it stays
   * `undefined`. Use `ceiling` of `getMasterData()`. Kept for compatibility.
   */
  ceiling?: number;
  /**
   * @deprecated The server does not send this field in `securitiesSummary`, so it stays
   * `undefined`. Use `floor` of `getMasterData()`. Kept for compatibility.
   */
  floor?: number;
  /**
   * @deprecated The server does not send this field in `securitiesSummary`, so it stays
   * `undefined`. Use `refPrice` of `getMasterData()`. Kept for compatibility.
   */
  refPrice?: number;
  /**
   * Raw text companions of the price/value fields above, exactly as the server sent them (a JSON
   * number is converted to its text). `""` when the field is missing or null. Use these (or a decimal
   * library) when you need exact decimal precision: the `number` fields are approximate.
   * Always set by the SDK; optional only so that user-built literals of this type keep compiling.
   */
  /** Text of the server's `priceChange`. */
  priceChangeRaw?: string;
  /** Text of the server's `priceChangePercentage`. */
  priceChangePercentRaw?: string;
  /** Text of the server's `open`. */
  openPriceRaw?: string;
  /** Text of the server's `high`. */
  highPriceRaw?: string;
  /** Text of the server's `low`. */
  lowPriceRaw?: string;
  /** Text of the server's `close`. */
  closePriceRaw?: string;
  /** Text of the server's `average`. */
  averagePriceRaw?: string;
  /** Text of the server's `totalMatchValue`. */
  totalMatchValueRaw?: string;
  /** Text of the server's `totalTradeBuy`. */
  totalTradeBuyRaw?: string;
  /** Text of the server's `totalTradeSell`. */
  totalTradeSellRaw?: string;
  /** Text of the server's `totalForeignBuyValue`. */
  totalForeignBuyValueRaw?: string;
  /** Text of the server's `totalForeignSellValue`. */
  totalForeignSellValueRaw?: string;
  /** Text of the server's `totalDealValue`. */
  totalDealValueRaw?: string;
  /** Text of the server's `openInterest`. */
  openInterestRaw?: string;
  /** Text of the server's `settlementPrice`. */
  settlementPriceRaw?: string;
}

export function securitiesSummaryFromList(data: Dict[]): SecuritiesSummary[] {
  return data.map((item) => ({
    symbol: text(item.symbol),
    tradingDate: text(item.tradingDate),
    priceChange: toNumber(item.priceChange),
    priceChangePercent: toNumber(item.priceChangePercentage),
    openPrice: toNumber(item.open),
    highPrice: toNumber(item.high),
    lowPrice: toNumber(item.low),
    closePrice: toNumber(item.close),
    averagePrice: toNumber(item.average),
    totalMatch: toInt(item.totalMatch),
    totalMatchValue: toNumber(item.totalMatchValue),
    totalBuy: toInt(item.totalBuy),
    totalTradeBuy: toNumber(item.totalTradeBuy),
    totalSell: toInt(item.totalSell),
    totalTradeSell: toNumber(item.totalTradeSell),
    totalForeignBuy: toInt(item.totalForeignBuy),
    totalForeignBuyValue: toNumber(item.totalForeignBuyValue),
    totalForeignSell: toInt(item.totalForeignSell),
    totalForeignSellValue: toNumber(item.totalForeignSellValue),
    remainForeignRoom: toInt(item.remainForeignRoom),
    totalForeignRoom: toInt(item.totalForeignRoom),
    totalDeal: toInt(item.totalDeal),
    totalDealValue: toNumber(item.totalDealValue),
    openInterest: toNumber(item.openInterest),
    settlementPrice: toNumber(item.settlementPrice),
    ceiling: toOptFloat(item.ceiling),
    floor: toOptFloat(item.floor),
    refPrice: toOptFloat(item.refPrice),
    priceChangeRaw: rawText(item.priceChange),
    priceChangePercentRaw: rawText(item.priceChangePercentage),
    openPriceRaw: rawText(item.open),
    highPriceRaw: rawText(item.high),
    lowPriceRaw: rawText(item.low),
    closePriceRaw: rawText(item.close),
    averagePriceRaw: rawText(item.average),
    totalMatchValueRaw: rawText(item.totalMatchValue),
    totalTradeBuyRaw: rawText(item.totalTradeBuy),
    totalTradeSellRaw: rawText(item.totalTradeSell),
    totalForeignBuyValueRaw: rawText(item.totalForeignBuyValue),
    totalForeignSellValueRaw: rawText(item.totalForeignSellValue),
    totalDealValueRaw: rawText(item.totalDealValue),
    openInterestRaw: rawText(item.openInterest),
    settlementPriceRaw: rawText(item.settlementPrice),
  }));
}

export interface SecuritiesSummaryRequest {
  from: string;
  to: string;
  symbol?: string;
  index?: string;
  pageIndex?: number;
  pageSize?: number;
}

export function securitiesSummaryRequestToParams(req: SecuritiesSummaryRequest): Dict {
  const params: Dict = {
    from: req.from,
    to: req.to,
    pageIndex: req.pageIndex ?? DEFAULT_PAGE,
    pageSize: req.pageSize ?? DEFAULT_SIZE,
  };
  if (req.symbol !== undefined) params.symbol = req.symbol;
  if (req.index !== undefined) params.index = req.index;
  return params;
}

// ---------------------------------------------------------------------------
// Master data
// ---------------------------------------------------------------------------
export interface MasterDataRequest {
  from?: string;
  to?: string;
  pageIndex?: number;
  pageSize?: number;
}

/** Only the date bounds that were set are sent, plus the paging keys. */
export function masterDataRequestToParams(req: MasterDataRequest): Dict {
  const params: Dict = {};
  if (req.from !== undefined) params.from = req.from;
  if (req.to !== undefined) params.to = req.to;
  params.pageIndex = req.pageIndex ?? DEFAULT_PAGE;
  params.pageSize = req.pageSize ?? DEFAULT_SIZE;
  return params;
}

export interface MasterData {
  board?: Board | string;
  symbol: string;
  tradingDate: string;
  ceiling: number;
  floor: number;
  refPrice: number;
}

export function masterDataFromList(data: Dict[]): MasterData[] {
  return data.map((item) => ({
    board: toBoard(item.board),
    symbol: text(item.symbol),
    tradingDate: text(item.tradingDate),
    ceiling: toNumber(item.ceiling),
    floor: toNumber(item.floor),
    refPrice: toNumber(item.refPrice),
  }));
}

// ---------------------------------------------------------------------------
// Corporate actions
// ---------------------------------------------------------------------------
export interface CorporateActionsRequest {
  /** Start date `YYYY/MM/DD`. */
  from: string;
  /** End date `YYYY/MM/DD` (at most 5 days after `from`). */
  to: string;
  /** Ticker symbol; undefined asks for every security. */
  symbol?: string;
  /** `"vn"` (default) or `"en"`. */
  language?: string;
  pageIndex?: number;
  /** The server accepts 10, 20, 50 or 100. */
  pageSize?: number;
}

/** Query params for the endpoint (`symbol` only when set). */
export function corporateActionsRequestToParams(req: CorporateActionsRequest): Dict {
  const params: Dict = {
    from: req.from,
    to: req.to,
    language: req.language ?? 'vn',
    pageIndex: req.pageIndex ?? DEFAULT_PAGE,
    pageSize: req.pageSize ?? 100,
  };
  if (req.symbol !== undefined) params.symbol = req.symbol;
  return params;
}

/**
 * One corporate action (dividend, bonus shares, rights issue, ...) of a security.
 *
 * Every field is the string the server sends: dates stay `YYYY/MM/DD` text and `ratio` is not
 * parsed, because its meaning depends on the event type. A field the server leaves blank
 * (a newly announced event has no ex-right date or ratio yet) is `""`.
 */
export interface CorporateAction {
  symbol: string;
  eventTitle: string;
  exrightDate: string;
  recordDate: string;
  issueDate: string;
  /** Exchange code, e.g. `"HOSE"`. */
  exchange: string;
  /** Event ratio as text, e.g. `"0.9388"`. */
  ratio: string;
}

export function corporateActionsFromList(data: Dict[]): CorporateAction[] {
  return data.map((item) => ({
    symbol: text(item.symbol),
    eventTitle: text(item.eventTitle),
    exrightDate: text(item.exrightDate),
    recordDate: text(item.recordDate),
    issueDate: text(item.issueDate),
    exchange: text(item.exchange),
    ratio: text(item.ratio),
  }));
}
