// ---------------------------------------------------------------------------
// Main client classes
// ---------------------------------------------------------------------------
export { Auth, Data, Trading, Stream, asyncTradingWs, tradingWs } from './client.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
export { Config } from './config.js';
export type { ConfigOptions } from './config.js';

// ---------------------------------------------------------------------------
// Exceptions
// ---------------------------------------------------------------------------
export {
  SSIError,
  APIError,
  AuthenticationError,
  ForbiddenError,
  RateLimitError,
  WebSocketError,
  TradingWSError,
  ValidationError,
  ConfigurationError,
  SmartOTPPendingError,
  SmartOTPRejectedError,
  ReauthenticationRequired,
  DuplicateRequestError,
} from './exceptions.js';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------
export {
  AccountType,
  Board,
  Timeframe,
  ALLOWED_TIMEFRAMES,
  OrderSide,
  OrderType,
  OrderStatus,
  StreamingMethod,
  StreamingChannel,
  StreamingType,
  DataTopic,
  DataType,
  HTTPStatus,
  ServerErrorCode,
  FCOType,
  FCOOperator,
  FCOStatus,
} from './enums/index.js';
export type { FCOStatusLike, FCOTypeLike, FCOOperatorLike } from './enums/index.js';

// ---------------------------------------------------------------------------
// Models / Types and their builders
// ---------------------------------------------------------------------------
export * from './models/index.js';

// ---------------------------------------------------------------------------
// Services (for direct use if needed)
// ---------------------------------------------------------------------------
export {
  TokenManager,
  AccountService,
  MarketDataService,
  TradingService,
  PortfolioService,
  StreamingService,
  TradingWSService,
  classifyDataMessage,
  classifyTradingMessage,
  parseDataMessage,
  parseTradingMessage,
} from './services/index.js';
export type {
  DataCallback,
  TradingCallback,
  HeartbeatCallback,
  ResponseCallback,
  ConnectionCallback,
  DataKind,
  TradingKind,
  FcoParamsKind,
  FcoListOptions,
  OrderBookQuery,
} from './services/index.js';

// ---------------------------------------------------------------------------
// Transport (advanced use)
// ---------------------------------------------------------------------------
export {
  RestClient,
  WebSocketClient,
  TradingWSClient,
  MUTATING_METHODS,
  buildCommand,
  unwrap,
  tradingEventFromFrame,
  TradingEvent,
} from './transport/index.js';
export type {
  MessageHandler,
  TokenProvider,
  WebSocketClientOptions,
  ConnectionEvent,
  ConnectionState,
  TradingWSResponse,
  TradingWSClientOptions,
  TradingEventKind,
} from './transport/index.js';

export type { CloseInfo } from './transport/closeInfo.js';

export type {
  SubscribeAckResult,
  SubscribeAckRejection,
  SubscribeRejectCategory,
} from './models/tradingWsAck.js';
export type { SubscribeAckOptions } from './transport/tradingWs.js';

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
export {
  sign,
  toFloat,
  toInt,
  toNumber,
  toPrice,
  RateLimiter,
  convertToDatetimeStr,
  todayDateStr,
  fromBeginningOfDay,
  fromEndOfDay,
  generateRequestId,
  buildTopic,
  buildTopics,
  TOPIC_TYPES,
  STREAM_INTERVALS,
  STREAM_INTERVAL_ALL,
  redact,
  mask,
} from './utils/index.js';
export type { StreamInterval } from './utils/index.js';

// ---------------------------------------------------------------------------
// Version
// ---------------------------------------------------------------------------
export { VERSION } from './version.js';
