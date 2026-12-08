/**
 * Trading WebSocket service: order entry, FCO and account queries over one socket. Open it with
 * `asyncTradingWs(auth)`; `Trading` and `Stream` never connect to it.
 *
 * Order methods return the immediate ack (`orderStatus` `PD`); the outcome arrives on the order
 * events (`subscribeOrderEvents`). Commands are never retried or re-sent, not even when the server
 * refuses the signature (401006/401008/401013 fail the call at once with the server's code).
 */
import { Config } from '../config.js';
import { FCOStatusLike, FCOTypeLike } from '../enums/fco.js';
import { OrderSide, OrderType } from '../enums/trading.js';
import { ValidationError } from '../exceptions.js';
import {
  BatchCancelOrderItem,
  BatchOrderResponse,
  BatchPlaceOrderItem,
  BullBearParams,
  CancelOrderResponse,
  FCOCancelRequest,
  FCOCancelResponse,
  FCOPlaceResponse,
  GTDParams,
  ModifyOrderResponse,
  OCOParams,
  PlaceOrderResponse,
  PriceLike,
  StopParams,
  TrailingStopParams,
  batchOrderResponseFromDict,
  bullBearToPayload,
  cancelOrderResponseFromDict,
  cancelOrderToPayload,
  fcoCancelResponseFromDict,
  fcoCancelToPayload,
  fcoOrderBookRequestToParams,
  fcoPlaceResponseFromDict,
  gtdToPayload,
  modifyOrderResponseFromDict,
  modifyOrderToPayload,
  ocoToPayload,
  placeOrderResponseFromDict,
  placeOrderToPayload,
  stopToPayload,
  trailingStopToPayload,
} from '../models/index.js';
import type { CloseInfo } from '../transport/closeInfo.js';
import type { SubscribeAckResult } from '../models/tradingWsAck.js';
import { SubscribeAckOptions, TradingWSClient, TradingWSResponse } from '../transport/tradingWs.js';
import { Dict, toJsonNumber, toPriceDecimal } from '../utils/converter.js';
import { getDeviceId } from '../utils/device.js';
import { buildTopic } from '../utils/topic.js';
import {
  requireDateRange,
  requireNonEmpty,
  requireNonNegative,
  requirePositiveInt,
} from '../utils/validator.js';
import {
  buildBatchCancel,
  buildBatchPlace,
  buildCancelOrder,
  buildFcoList,
  buildFcoParams,
  buildModifyOrder,
  buildPlaceOrder,
} from './trading.js';

const TRADING_CHANNEL = 'TRADING';

/** The kind of conditional order, to pick the payload builder (Python dispatches on the class). */
export type FcoParamsKind =
  | { kind: 'gtd'; params: GTDParams }
  | { kind: 'stop'; params: StopParams }
  | { kind: 'trailingStop'; params: TrailingStopParams }
  | { kind: 'oco'; params: OCOParams }
  | { kind: 'bullBear'; params: BullBearParams };

export interface FcoListOptions {
  fcoId?: string;
  type?: FCOTypeLike | string;
  processStatus?: FCOStatusLike | string;
  symbol?: string;
  side?: OrderSide | string;
  /** Dates only, `YYYY/MM/DD`; a value with a time throws a `ValidationError`, no frame is sent. */
  fromDate?: string;
  /** Dates only, `YYYY/MM/DD`; a value with a time throws a `ValidationError`, no frame is sent. */
  toDate?: string;
  pageIndex?: number;
  pageSize?: number;
}

export interface OrderBookQuery {
  /** REQUIRED (typed optional to keep the signature): `YYYY/MM/DD`; missing/blank throws a `ValidationError`, no frame is sent. */
  fromDate?: string;
  /** REQUIRED (typed optional to keep the signature): `YYYY/MM/DD`, not before `fromDate`; missing/blank throws a `ValidationError`, no frame is sent. */
  toDate?: string;
  symbol?: string;
  orderStatus?: string;
  pageIndex?: number;
  pageSize?: number;
}

/** `order.<account>` / `portfolio.<account>`: one account only, no wildcard or list. */
function accountTopic(kind: string, accountNo: string): string {
  requireNonEmpty(accountNo, 'accountNo');
  if (accountNo.includes('*') || accountNo.includes(',')) {
    throw new ValidationError('subscribe to one account at a time (no wildcard or list)');
  }
  return buildTopic(kind, accountNo);
}

/**
 * Parse the WS batch result with a strict `success`: true ONLY when the raw value is the boolean
 * `true` (the string "false", 1, "true", null, a missing field are all false). The shared REST
 * parser (`batchOrderResponseFromDict`) is left as it is (it uses `Boolean(...)`); the raw
 * results are normalised here first, so this applies to the two WS batch calls only.
 */
function strictBatchResponse(result: unknown): BatchOrderResponse {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return batchOrderResponseFromDict(result);
  const record = result as Dict;
  if (!Array.isArray(record.results)) return batchOrderResponseFromDict(record);
  const results = (record.results as unknown[]).map((item) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? { ...(item as Dict), success: (item as Dict).success === true }
      : item,
  );
  return batchOrderResponseFromDict({ ...record, results });
}

function withClientId(params: Dict, clientId: string): Dict {
  if (clientId) params.clientId = clientId;
  return params;
}

function asDict(value: unknown): Dict {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {};
}

export class TradingWSService {
  constructor(
    private readonly ws: TradingWSClient,
    private readonly config: Config,
  ) {}

  /** The underlying transport (set `client.onEvent` to receive events). */
  get client(): TradingWSClient {
    return this.ws;
  }

  async close(): Promise<void> {
    return this.ws.close();
  }

  /**
   * Called once when the server closes the socket or it drops (code 1006 when there was no close
   * frame); not called for a `close()` you make yourself. Errors in the callback are swallowed.
   * `info.reason` is server text for humans, cut to 120 characters; do not branch on it.
   */
  get onClose(): ((info: CloseInfo) => void) | undefined {
    return this.ws.onClose ?? undefined;
  }
  set onClose(callback: ((info: CloseInfo) => void) | undefined) {
    this.ws.onClose = callback ?? null;
  }

  /** The last close the server (or a drop) caused; `null` before the first one. */
  get lastCloseInfo(): CloseInfo | null {
    return this.ws.lastCloseInfo;
  }

  /** Send any command and return its first response frame (no retry). */
  async command(method: string, params: Record<string, unknown>): Promise<TradingWSResponse> {
    requireNonEmpty(method, 'method');
    return this.ws.request(method, params);
  }

  // ── orders ──

  async placeOrder(
    accountNo: string,
    symbol: string,
    side: OrderSide,
    quantity: number,
    price: PriceLike | null | undefined,
    orderType: OrderType,
    clientRequestId?: string,
  ): Promise<PlaceOrderResponse> {
    if (price !== undefined && price !== null) requireNonNegative(toPriceDecimal(price), 'price');
    const request = buildPlaceOrder(
      accountNo,
      symbol,
      side,
      quantity,
      price,
      orderType,
      this.config,
      clientRequestId,
    );
    const response = await this.ws.request('order.place', placeOrderToPayload(request));
    return placeOrderResponseFromDict(asDict(response.result));
  }

  async amendOrder(
    accountNo: string,
    price?: PriceLike | null,
    quantity?: number,
    orderId?: string,
    clientRequestId?: string,
  ): Promise<ModifyOrderResponse> {
    const request = buildModifyOrder(accountNo, orderId, clientRequestId, price, quantity, this.config);
    const response = await this.ws.request('order.amend', modifyOrderToPayload(request));
    return modifyOrderResponseFromDict(asDict(response.result));
  }

  async cancelOrder(
    accountNo: string,
    orderId?: string,
    clientRequestId?: string,
  ): Promise<CancelOrderResponse> {
    const request = buildCancelOrder(accountNo, orderId, clientRequestId, this.config);
    const response = await this.ws.request('order.cancel', cancelOrderToPayload(request));
    return cancelOrderResponseFromDict(asDict(response.result));
  }

  /**
   * Place up to `Config.maxBatchOrders` orders in one command (one bad order rejects all).
   * Returns the raw response frame; for the typed `results[]` use `placeBatchOrders`.
   */
  async batchNewOrders(orders: readonly BatchPlaceOrderItem[]): Promise<TradingWSResponse> {
    const request = buildBatchPlace(orders, this.config);
    return this.ws.request('order.batchNew', { ...request });
  }

  /** Cancel a batch of orders. Returns the raw response frame; for the typed `results[]` use `cancelBatchOrders`. */
  async batchCancelOrders(orders: readonly BatchCancelOrderItem[]): Promise<TradingWSResponse> {
    const request = buildBatchCancel(orders, this.config);
    return this.ws.request('order.batchCancel', { ...request });
  }

  /**
   * `order.batchNew` with the typed result: the same command as `batchNewOrders`, but the
   * response is parsed into the REST `BatchOrderResponse` (`batchRequestId`, `results[]`).
   *
   * `success: true` on a result only means the server accepted the order for processing
   * (`status` is `PD`, pending): the outcome of each order arrives later on the order events
   * (`subscribeOrderEvents`). A result with `success: false` carries `errorCode`/`errorMessage`.
   * Parsing is lenient: a missing, null or malformed `results` is an empty array, nothing throws.
   * `success` is strict: true only for the JSON boolean `true`; the string "false", a number or
   * any other value is false (the REST batch calls still use the older `Boolean(...)` parse).
   */
  async placeBatchOrders(orders: readonly BatchPlaceOrderItem[]): Promise<BatchOrderResponse> {
    const response = await this.batchNewOrders(orders);
    return strictBatchResponse(response.result);
  }

  /** `order.batchCancel` with the typed result; same meaning of `success` (strict: only the boolean `true`) and same lenient parsing as `placeBatchOrders`. */
  async cancelBatchOrders(orders: readonly BatchCancelOrderItem[]): Promise<BatchOrderResponse> {
    const response = await this.batchCancelOrders(orders);
    return strictBatchResponse(response.result);
  }

  // ── FCO ──

  /** Place a conditional order (`fco.place`) from the same params as REST. */
  async placeFco(order: FcoParamsKind): Promise<FCOPlaceResponse> {
    let payload: Dict;
    switch (order.kind) {
      case 'gtd':
        payload = gtdToPayload(buildFcoParams(order.params, this.config));
        break;
      case 'stop':
        payload = stopToPayload(buildFcoParams(order.params, this.config));
        break;
      case 'trailingStop':
        payload = trailingStopToPayload(buildFcoParams(order.params, this.config));
        break;
      case 'oco':
        payload = ocoToPayload(buildFcoParams(order.params, this.config));
        break;
      case 'bullBear':
        payload = bullBearToPayload(buildFcoParams(order.params, this.config));
        break;
      default:
        throw new ValidationError('Invalid FCO params type');
    }
    const response = await this.ws.request('fco.place', payload);
    return fcoPlaceResponseFromDict(asDict(response.result));
  }

  async cancelFco(fcoId: string, code?: string): Promise<FCOCancelResponse> {
    requireNonEmpty(fcoId, 'fcoId');
    const request: FCOCancelRequest = {
      fcoId,
      deviceId: getDeviceId(),
      userAgent: this.config.userAgent,
      code,
    };
    const response = await this.ws.request('fco.cancel', fcoCancelToPayload(request));
    return fcoCancelResponseFromDict(asDict(response.result));
  }

  /**
   * List FCO orders (`fco.list`). `fromDate` / `toDate` are `YYYY/MM/DD` only: a value with a
   * time throws a `ValidationError` before the frame is sent.
   */
  async listFco(accountNo: string, options: FcoListOptions = {}): Promise<TradingWSResponse> {
    if (Array.isArray(options.processStatus)) {
      throw new ValidationError('fco.list takes a single process_status, not a list');
    }
    return this.ws.request('fco.list', buildFcoList({ accountNo, ...options }));
  }

  /**
   * The order book of a conditional order (`fco.orderbook`). `pageIndex` (default 1) and `pageSize`
   * (default 10) are optional, same as REST `getFcoOrderBook`; each must be an integer >= 1,
   * otherwise a `ValidationError` is thrown before any frame is sent. The server sets no upper
   * bound on either.
   */
  async fcoOrderBook(fcoId: string, pageIndex?: number, pageSize?: number): Promise<TradingWSResponse> {
    requireNonEmpty(fcoId, 'fcoId');
    const index = pageIndex === undefined || pageIndex === null ? 1 : requirePositiveInt(pageIndex, 'pageIndex');
    const size = pageSize === undefined || pageSize === null ? 10 : requirePositiveInt(pageSize, 'pageSize');
    return this.ws.request('fco.orderbook', fcoOrderBookRequestToParams({ fcoId, pageIndex: index, pageSize: size }));
  }

  async fcoStatusHistory(fcoId: string): Promise<TradingWSResponse> {
    requireNonEmpty(fcoId, 'fcoId');
    return this.ws.request('fco.statusHistory', { fcoId });
  }

  // ── events ──

  async subscribeOrderEvents(accountNo: string): Promise<void> {
    return this.ws.subscribe(TRADING_CHANNEL, [accountTopic('order', accountNo)]);
  }

  /**
   * `subscribeOrderEvents` that WAITS for the server ack and returns it typed. See
   * `TradingWSClient.subscribeWithAck` for the ack matching, the timeout (`options.timeoutMs`,
   * default `requestTimeoutMs`), the one-at-a-time order and the errors: `status: 'error'` throws
   * `TradingWSError`, no ack in time or a closed socket throws `WebSocketError`. `partial` and
   * `rejected` come from parsing the ack TEXT (names are dropped); `subscribeOrderEvents` is
   * unchanged and does not wait.
   */
  async subscribeOrderEventsWithAck(
    accountNo: string,
    options: SubscribeAckOptions = {},
  ): Promise<SubscribeAckResult> {
    return this.ws.subscribeWithAck(TRADING_CHANNEL, [accountTopic('order', accountNo)], options);
  }

  /** `subscribePortfolioEvents` that waits for the ack; same behaviour as `subscribeOrderEventsWithAck`. */
  async subscribePortfolioEventsWithAck(
    accountNo: string,
    options: SubscribeAckOptions = {},
  ): Promise<SubscribeAckResult> {
    return this.ws.subscribeWithAck(TRADING_CHANNEL, [accountTopic('portfolio', accountNo)], options);
  }

  async unsubscribeOrderEvents(accountNo: string): Promise<void> {
    return this.ws.unsubscribe(TRADING_CHANNEL, [accountTopic('order', accountNo)]);
  }

  async subscribePortfolioEvents(accountNo: string): Promise<void> {
    return this.ws.subscribe(TRADING_CHANNEL, [accountTopic('portfolio', accountNo)]);
  }

  async unsubscribePortfolioEvents(accountNo: string): Promise<void> {
    return this.ws.unsubscribe(TRADING_CHANNEL, [accountTopic('portfolio', accountNo)]);
  }

  /** Drop every trading subscription of this socket. */
  async unsubscribeAllEvents(): Promise<void> {
    return this.ws.unsubscribe(TRADING_CHANNEL, []);
  }

  // ── queries ──

  async queryPosition(accountNo: string, querySummary = true): Promise<TradingWSResponse> {
    requireNonEmpty(accountNo, 'accountNo');
    return this.ws.request(
      'query.position',
      withClientId({ accountNo, querySummary: Boolean(querySummary) }, this.config.clientId),
    );
  }

  /** `price` goes out as a JSON number; omit it to let the server use its reference price. */
  async queryMaxBuySell(accountNo: string, symbol: string, price?: PriceLike | null): Promise<TradingWSResponse> {
    requireNonEmpty(accountNo, 'accountNo');
    requireNonEmpty(symbol, 'symbol');
    const params: Dict = { accountNo, symbol: symbol.toUpperCase() };
    if (price !== undefined && price !== null) {
      requireNonNegative(toPriceDecimal(price), 'price');
      params.price = toJsonNumber(price, 'price');
    }
    return this.ws.request('query.maxBuySell', params);
  }

  async queryAccountBalance(accountNo: string): Promise<TradingWSResponse> {
    requireNonEmpty(accountNo, 'accountNo');
    return this.ws.request('query.accountBalance', withClientId({ accountNo }, this.config.clientId));
  }

  async queryPpmmrAccount(accountNo: string): Promise<TradingWSResponse> {
    requireNonEmpty(accountNo, 'accountNo');
    return this.ws.request('query.ppmmrAccount', { accountNo });
  }

  /**
   * `query.orderBook`. `query.fromDate` and `query.toDate` are REQUIRED (the server rejects a
   * request without them): a missing, `null`, empty or blank value throws a `ValidationError`
   * before anything is sent. Dates only, `YYYY/MM/DD`, `fromDate` <= `toDate`. The properties are
   * typed optional only so the signature stays unchanged. `symbol`, `orderStatus`, `pageIndex`
   * and `pageSize` are optional.
   */
  async queryOrderBook(accountNo: string, query: OrderBookQuery = {}): Promise<TradingWSResponse> {
    requireNonEmpty(accountNo, 'accountNo');
    const from = requireNonEmpty(query.fromDate, 'from') as string;
    const to = requireNonEmpty(query.toDate, 'to') as string;
    requireDateRange(from, to);
    const params: Dict = { accountNo, from, to };
    for (const [name, extra] of [
      ['symbol', query.symbol],
      ['orderStatus', query.orderStatus],
      ['pageIndex', query.pageIndex],
      ['pageSize', query.pageSize],
    ] as const) {
      if (extra !== undefined) params[name] = extra;
    }
    return this.ws.request('query.orderBook', params);
  }
}
