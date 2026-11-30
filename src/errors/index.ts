/** Everything error-related, importable from one place: `import { AppError } from '../errors'`. */
export { ERRORS, AppError, type ErrorCode } from './appError';
export { serviceError, type ServiceError } from './serviceError';
export { toErrorResponse, withErrorHandling, type ErrorBody, type JsonHandler } from './httpErrorHandler';
