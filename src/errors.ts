/**
 * An error from an outside service (OpenAI, Azure OpenAI), with the details
 * the upload endpoint needs to decide what to tell the caller:
 *   status  the HTTP status the service returned (400 bad image, 401 bad key,
 *           429 rate limited, 5xx service problem), if any
 *   code    the service's own error code, e.g. "content_filter", if any
 *
 * Errors thrown by the openai SDK already have these fields, so they fit too.
 */
export type ServiceError = Error & { status?: number; code?: string | null };

/** Create a ServiceError. */
export function serviceError (message: string, details: { status?: number; code?: string | null } = {}): ServiceError {
  return Object.assign(new Error(message), details);
}
