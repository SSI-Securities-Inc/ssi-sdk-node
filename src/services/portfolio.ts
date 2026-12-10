import { RestClient } from '../transport/restClient.js';
import {
  EP_ACCOUNT_BALANCE,
  EP_ACCOUNT_PPMMR,
  EP_ORDER_HISTORY,
  EP_POSITIONS,
  DEFAULT_PAGE,
  DEFAULT_SIZE,
} from '../constants.js';
import {
  AccountBalance,
  AllDerivativePosition,
  DerivativeAccountBalance,
  DerivativePPMMR,
  DerivativePosition,
  EquityAccountBalance,
  EquityPPMMR,
  EquityPosition,
  Order,
  OrderBook,
  PPMMR,
  Position,
  accountBalanceFromDict,
  accountBalanceToParams,
  orderBookFromDict,
  orderBookToParams,
  positionFromDict,
  positionsToParams,
  ppmmrFromDict,
  ppmmrToParams,
} from '../models/portfolio.js';
import { ValidationError } from '../exceptions.js';
import { todayDateStr } from '../utils/datetime.js';
import { requireNonEmpty } from '../utils/validator.js';

/** Optional parameters of the position calls (always the last argument). */
export interface PositionQueryOptions {
  /** Default `true` (as before). Sent to the server as is; the SDK gives `false` no meaning. */
  querySummary?: boolean;
}

/** Optional filters of the order book calls (always the last argument). */
export interface OrderBookQueryOptions {
  /** Sent only when not blank (trimmed). Passed to the server as is. */
  symbol?: string;
  /** Sent only when not blank (trimmed). Passed to the server as is. */
  orderStatus?: string;
}

/** `querySummary`: `true` unless the caller gave a boolean; anything else is refused. */
function querySummaryOf(options: PositionQueryOptions | undefined): boolean {
  const value = options?.querySummary;
  if (value === undefined || value === null) return true;
  if (typeof value !== 'boolean') throw new ValidationError('querySummary must be a boolean');
  return value;
}

/** A filter value: `undefined` when absent or blank, else the trimmed text. */
function filterOf(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export class PortfolioService {
  constructor(private readonly restClient: RestClient) {}

  private get clientId(): string {
    return this.restClient.getConfig().clientId;
  }

  private async fetchBalance(accountNo: string): Promise<AccountBalance> {
    const params = accountBalanceToParams({ clientId: this.clientId, accountNo });
    return accountBalanceFromDict(await this.restClient.get(EP_ACCOUNT_BALANCE, params));
  }

  /** Equity balance of a trading account; `undefined` when the account has no equity section. */
  async getEquityBalance(accountNo: string): Promise<EquityAccountBalance | undefined> {
    requireNonEmpty(accountNo, 'accountNo');
    return (await this.fetchBalance(accountNo)).equity;
  }

  /** Derivative balance of a trading account; `undefined` when it has no derivative section. */
  async getDerivativeBalance(accountNo: string): Promise<DerivativeAccountBalance | undefined> {
    requireNonEmpty(accountNo, 'accountNo');
    return (await this.fetchBalance(accountNo)).derivative;
  }

  private async fetchOrderBook(
    accountNo: string,
    fromDate: string,
    toDate: string,
    options?: OrderBookQueryOptions,
  ): Promise<OrderBook> {
    const symbol = filterOf(options?.symbol, 'symbol');
    const orderStatus = filterOf(options?.orderStatus, 'orderStatus');
    const params = orderBookToParams({
      accountNo,
      fromDate,
      toDate,
      page: DEFAULT_PAGE,
      size: DEFAULT_SIZE,
      symbol,
      orderStatus,
    });
    return orderBookFromDict(await this.restClient.get(EP_ORDER_HISTORY, params));
  }

  /** Today's orders of a trading account; optional `symbol`/`orderStatus` filters. */
  async getTodayOrders(accountNo: string, options?: OrderBookQueryOptions): Promise<Order[]> {
    requireNonEmpty(accountNo, 'accountNo');
    const today = todayDateStr();
    return (await this.fetchOrderBook(accountNo, today, today, options)).orders;
  }

  /** Orders within a date range (`YYYY/MM/DD`); optional `symbol`/`orderStatus` filters. */
  async getHistoricalOrders(
    accountNo: string,
    fromDate: string,
    toDate: string,
    options?: OrderBookQueryOptions,
  ): Promise<Order[]> {
    requireNonEmpty(accountNo, 'accountNo');
    requireNonEmpty(fromDate, 'fromDate');
    requireNonEmpty(toDate, 'toDate');
    return (await this.fetchOrderBook(accountNo, fromDate, toDate, options)).orders;
  }

  private async fetchPositions(accountNo: string, options?: PositionQueryOptions): Promise<Position> {
    const params = positionsToParams({
      clientId: this.clientId,
      accountNo,
      querySummary: querySummaryOf(options),
    });
    return positionFromDict(await this.restClient.get(EP_POSITIONS, params), accountNo);
  }

  /** Equity positions; `undefined` when the account has none. */
  async getEquityPositions(
    accountNo: string,
    options?: PositionQueryOptions,
  ): Promise<EquityPosition[] | undefined> {
    requireNonEmpty(accountNo, 'accountNo');
    return (await this.fetchPositions(accountNo, options)).equity;
  }

  /** Open and closed derivative positions; `undefined` when the account has none. */
  async getDerivativePositions(
    accountNo: string,
    options?: PositionQueryOptions,
  ): Promise<AllDerivativePosition | undefined> {
    requireNonEmpty(accountNo, 'accountNo');
    return (await this.fetchPositions(accountNo, options)).derivative;
  }

  /** Open derivative positions (empty when the account has no derivative section). */
  async getOpenDerivativePositions(
    accountNo: string,
    options?: PositionQueryOptions,
  ): Promise<DerivativePosition[]> {
    return (await this.getDerivativePositions(accountNo, options))?.openPositions ?? [];
  }

  /** Closed derivative positions (empty when the account has no derivative section). */
  async getClosedDerivativePositions(
    accountNo: string,
    options?: PositionQueryOptions,
  ): Promise<DerivativePosition[]> {
    return (await this.getDerivativePositions(accountNo, options))?.closedPositions ?? [];
  }

  private async fetchPpmmr(accountNo: string): Promise<PPMMR> {
    return ppmmrFromDict(await this.restClient.get(EP_ACCOUNT_PPMMR, ppmmrToParams({ accountNo })));
  }

  /** Equity purchasing power and margin ratios; `undefined` when the account has no equity section. */
  async getEquityPpmmr(accountNo: string): Promise<EquityPPMMR | undefined> {
    requireNonEmpty(accountNo, 'accountNo');
    return (await this.fetchPpmmr(accountNo)).equity;
  }

  /** Derivative purchasing power and margin ratios; `undefined` when it has no derivative section. */
  async getDerivativePpmmr(accountNo: string): Promise<DerivativePPMMR | undefined> {
    requireNonEmpty(accountNo, 'accountNo');
    return (await this.fetchPpmmr(accountNo)).derivative;
  }
}
