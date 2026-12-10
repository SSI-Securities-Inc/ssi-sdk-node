export enum HTTPStatus {
  OK = 200,
  NO_CONTENT = 204,
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  UNPROCESSABLE_ENTITY = 422,
  TOO_MANY_REQUESTS = 429,
  INTERNAL_SERVER_ERROR = 500,
  BAD_GATEWAY = 502,
  SERVICE_UNAVAILABLE = 503,
  GATEWAY_TIMEOUT = 504,
}

/**
 * Application error codes the FastConnect server returns in `{ code, msg }`.
 *
 * A few numbers are reused in different places; the later names are aliases of the first
 * (400104 is both "OTP could not be sent" and "symbol is required"). The signature codes
 * (4010xx) do not line up with the server's own error-code-mapping.json: trust the number.
 */
export enum ServerErrorCode {
  // auth / account / OTP
  CREDENTIAL_NOT_LINKED_TO_CLIENT = 400101,
  TWO_FA_INFO_ERROR = 400102,
  TWO_FA_INFO_MISSING = 400103,
  OTP_SEND_FAILED = 400104,
  SYMBOL_REQUIRED = 400104,
  PUSH_APPROVAL_CREATE_FAILED = 400171,
  OTP_VERIFICATION_FAILED = 401100,
  REFRESH_TOKEN_INVALID = 401101,
  REFRESH_CLIENT_MISSING = 401102,
  REFRESH_TOKEN_REVOKED_OR_EXPIRED = 401103, // reusing a refresh token revokes the whole apiKey
  REFRESH_API_KEY_GONE = 401104,
  INVALID_API_CREDENTIAL = 401105,
  TOKEN_WITHOUT_OTP = 401105,
  PUSH_APPROVAL_NOT_FOUND = 401113,
  PUSH_APPROVAL_PENDING = 401114, // arrives as HTTP 202, not as an error status
  SMART_OTP_PENDING = 401114,
  PUSH_APPROVAL_REJECTED = 401115,
  PUSH_APPROVAL_FOREIGN_TRANSACTION = 401116,
  NO_SCOPE_GRANTED = 403100,

  // request signature (X-Signature / WebSocket `signature`)
  SIGNATURE_MISSING = 401006,
  SIGNATURE_BODY_EMPTY = 401008,
  SIGNATURE_MISMATCH = 401013,
  SIGNATURE_INVALID = 401013,

  // trading
  MODIFY_PRICE_AND_QUANTITY = 400107,
  REPLAY_WINDOW_EXCEEDED = 400111,

  // market data validators
  SYMBOL_INVALID_CHARACTERS = 400006,
  FROM_AFTER_TO = 400202,
  BOARD_NOT_ALLOWED = 400208,
  TIMEFRAME_NOT_SUPPORTED = 400210, // also used when from/to are empty
  DATE_FORMAT_INVALID = 400213,
  INDEX_SUMMARY_NEEDS_ONE_OF = 504207,
  SECURITIES_INFO_NEEDS_ONE_OF = 504208,
  SECURITIES_SUMMARY_NEEDS_SYMBOL_XOR_INDEX = 504209,

  // Names follow the `msg` text of the server's error-code-mapping.json (FastConnect.Consumer.Api); the meaning is
  // not confirmed by the server team (meaning not confirmed). 401106-401108 and 500100/500101 can mean something else on
  // FastConnect.Data.Api and the trading APIs (for 500100/500101 the Vietnamese `msg_vi` differs from `msg`: an internal
  // error at the trading engine / the order router), so branch on the number plus the API, not on the name alone.
  // 401106-401108 are also refresh failures that need a new OTP (see REFRESH_REAUTH_CODES). This enum is the SDK's list
  // of recognised codes (there is no separate "known" set): recognising a code does not change how an error is mapped or retried.
  /** 401106 `Invalid token type: expected refresh token.` Part of the SDK's re-authenticate set. */
  REFRESH_TOKEN_WRONG_TYPE = 401106,
  /** 401107 `Refresh token missing jti claim.` Part of the SDK's re-authenticate set. */
  REFRESH_TOKEN_MISSING_JTI = 401107,
  /** 401108 `Refresh token missing key_id claim.` Part of the SDK's re-authenticate set. */
  REFRESH_TOKEN_MISSING_KEY_ID = 401108,
  /** 499 `Request cancelled`. */
  REQUEST_CANCELLED = 499,
  /** 500100 `Token verification failed: client_id mismatch.` (the mapping's Vietnamese text says "internal error at the trading engine"). */
  TOKEN_CLIENT_ID_MISMATCH = 500100,
  /** 500101 `Token verification failed: scopes claim missing.` (the mapping's Vietnamese text says "internal error at the order router"). */
  TOKEN_SCOPES_CLAIM_MISSING = 500101,
}
