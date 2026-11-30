/**
 * Reading the uploaded image out of an HTTP request.
 *
 * Two ways of sending an image are supported:
 *   1. Form upload (multipart/form-data) with the image in a field named "file".
 *      This is what Postman's "form-data" body and `curl -F "file=@photo.jpg"` send.
 *   2. The raw image bytes as the whole request body.
 *      Example: `curl --data-binary @photo.jpg "...?filename=photo.jpg"`
 */

import type { HttpRequest } from '@azure/functions';
import { HTTP, INTERNAL_MESSAGES, MAX_UPLOAD_BYTES, MULTIPART_OVERHEAD_BYTES } from '../constants';
import { AppError } from '../errors';

/** The uploaded file. */
export interface UploadedImage {
  buffer: Buffer;
  /** The file name the client sent, if any. Only stored as metadata, never trusted. */
  originalName?: string | null;
}

/**
 * Quick pre-check: reject obviously oversized uploads before reading them.
 * The Content-Length header is only a claim by the client, so the real size
 * is checked again after reading. The extra 64 KB allows for the form
 * wrapping that multipart uploads add around the file.
 *
 * @throws AppError PAYLOAD_TOO_LARGE
 */
export function rejectOversizedRequest(request: HttpRequest): void {
  const declaredLength = Number(request.headers.get(HTTP.CONTENT_LENGTH_HEADER) || 0);
  if (declaredLength > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES) {
    throw new AppError('PAYLOAD_TOO_LARGE', { maxBytes: MAX_UPLOAD_BYTES });
  }
}

/**
 * Pull the uploaded image out of the request.
 *
 * @throws AppError INVALID_REQUEST if the body can't be read or has no "file" field.
 */
export async function readImage(request: HttpRequest): Promise<UploadedImage> {
  const contentType = request.headers.get(HTTP.CONTENT_TYPE_HEADER) || '';

  try {
    // Option 1: form upload
    if (contentType.startsWith(HTTP.MULTIPART_FORM_DATA)) {
      const form = await request.formData();
      const file = form.get(HTTP.FORM_FIELD);

      // A text field (string) or a missing field is not a file upload.
      if (!file || typeof file === 'string') {
        throw new AppError('INVALID_REQUEST', { reason: INTERNAL_MESSAGES.MISSING_FORM_FIELD });
      }

      return { buffer: Buffer.from(await file.arrayBuffer()), originalName: file.name };
    }

    // Option 2: raw body
    return { buffer: Buffer.from(await request.arrayBuffer()), originalName: request.query.get(HTTP.FILENAME_QUERY) };
  } catch (err) {
    if (err instanceof AppError) throw err;
    // For example, a malformed multipart body.
    throw new AppError('INVALID_REQUEST', undefined, { cause: err });
  }
}
