/**
 * ============================================================================
 *  The error catalogue and AppError
 * ============================================================================
 *
 *  ERRORS lists every error the API can return: its code, HTTP status and the
 *  message shown to callers (the message text is in src/constants.ts).
 *  Code stops a request by throwing an AppError with one of these codes. src/errors/httpErrorHandler.ts turns it into the
 *  standard error response.
 *
 *  Messages are fixed per code, never copied from another service's error
 *  (those can contain internal details).
 * ============================================================================
 */

import { ERROR_MESSAGES } from '../constants';

/**
 * Every error code, with its HTTP status and the message shown to callers.
 * To add an error: add its message to ERROR_MESSAGES in src/constants.ts,
 * then its code and status here.
 */
export const ERRORS = {
  INVALID_REQUEST: { status: 400, message: ERROR_MESSAGES.INVALID_REQUEST },
  EMPTY_BODY: { status: 400, message: ERROR_MESSAGES.EMPTY_BODY },
  PAYLOAD_TOO_LARGE: { status: 413, message: ERROR_MESSAGES.PAYLOAD_TOO_LARGE },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: ERROR_MESSAGES.UNSUPPORTED_MEDIA_TYPE },
  IMAGE_UNREADABLE: { status: 422, message: ERROR_MESSAGES.IMAGE_UNREADABLE },
  QUALITY_TOO_LOW: { status: 422, message: ERROR_MESSAGES.QUALITY_TOO_LOW },
  CONTENT_BLOCKED: { status: 422, message: ERROR_MESSAGES.CONTENT_BLOCKED },
  MODERATION_UNAVAILABLE: { status: 502, message: ERROR_MESSAGES.MODERATION_UNAVAILABLE },
  QUALITY_CHECK_UNAVAILABLE: { status: 502, message: ERROR_MESSAGES.QUALITY_CHECK_UNAVAILABLE },
  STORAGE_UNAVAILABLE: { status: 502, message: ERROR_MESSAGES.STORAGE_UNAVAILABLE },
  INTERNAL_ERROR: { status: 500, message: ERROR_MESSAGES.INTERNAL_ERROR },
} as const satisfies Record<string, { status: number; message: string }>;

/** One of the error codes above, e.g. "QUALITY_TOO_LOW". */
export type ErrorCode = keyof typeof ERRORS;

/**
 * An expected error that should be returned to the caller.
 *
 * @example throw new AppError('QUALITY_TOO_LOW', { problems: ['blurry'] })
 * @example throw new AppError('MODERATION_UNAVAILABLE', undefined, { cause: err })
 *          (the cause is logged, never sent to the caller)
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, details?: Record<string, unknown>, options?: { cause?: unknown }) {
    super(ERRORS[code].message, options);
    this.name = 'AppError';
    this.code = code;
    this.status = ERRORS[code].status;
    this.details = details;
  }
}
