/**
 * ============================================================================
 *  Global error handler: one format for every error response
 * ============================================================================
 *
 *  Every error the API returns has the same JSON shape:
 *
 *    {
 *      "error": {
 *        "code": "QUALITY_TOO_LOW",            // fixed, machine-readable (see ERRORS)
 *        "message": "Image quality too low.",  // fixed, safe to show to users
 *        "details": { ... },                   // optional, extra facts for this code
 *        "requestId": "4f1c..."                // matches the server logs, for support
 *      }
 *    }
 *
 *  HOW TO USE IT
 *    Stop a request with:   throw new AppError('CONTENT_BLOCKED', { violations })
 *    Wrap the handler with: handler: withErrorHandling(async (request, context) => { ... })
 *    The wrapper turns any AppError into the response above. Any OTHER error
 *    (a bug, a crash) becomes a generic 500 INTERNAL_ERROR. Its real message
 *    is logged but never sent to the caller, so internal details don't leak.
 *
 *  The full original error is always logged with the requestId, so it can be
 *  found from a user's report.
 *
 *  Note: a 401 for a missing or wrong function key is returned by the Azure
 *  Functions host before our code runs, so it does not use this format.
 * ============================================================================
 */

import type { HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { AppError, type ErrorCode } from './appError';

/** The JSON body of every error response. */
export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
    requestId?: string;
  };
}

/**
 * Turn any error into an HTTP response in the standard format.
 * AppErrors keep their code and details; anything else becomes INTERNAL_ERROR.
 */
export function toErrorResponse(err: unknown, requestId?: string): HttpResponseInit {
  const appError = err instanceof AppError ? err : new AppError('INTERNAL_ERROR');
  const body: ErrorBody = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details && { details: appError.details }),
      ...(requestId && { requestId }),
    },
  };
  return { status: appError.status, jsonBody: body };
}

/** An HTTP handler that returns a plain response object (status, jsonBody, headers). */
export type JsonHandler = (request: HttpRequest, context: InvocationContext) => Promise<HttpResponseInit>;

/**
 * Wrap an HTTP handler so that every error it throws becomes a standard
 * error response, and is logged with the request id.
 *
 *   4xx (the caller's image or request was rejected): logged as a warning.
 *   5xx (a service or our code failed):               logged as an error,
 *                                                     with the full cause.
 */
export function withErrorHandling(handler: JsonHandler): JsonHandler {
  return async (request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    try {
      return await handler(request, context);
    } catch (err) {
      const response = toErrorResponse(err, context.invocationId);
      const status = response.status ?? 500;
      const code = (response.jsonBody as ErrorBody).error.code;

      if (status >= 500) {
        // Log the real error (and what caused it), which callers never see.
        context.error(`${code} (${status})`, err instanceof AppError ? (err.cause ?? err) : err);
      } else {
        const details = err instanceof AppError && err.details ? ` ${JSON.stringify(err.details)}` : '';
        const cause = err instanceof AppError ? err.cause : undefined;
        // Some 4xx errors have a hidden cause too, e.g. IMAGE_UNREADABLE keeps
        // the decoder's or OpenAI's message. Log it, so support can see why.
        if (cause) context.warn(`${code} (${status})${details}`, cause);
        else context.warn(`${code} (${status})${details}`);
      }
      return response;
    }
  };
}
