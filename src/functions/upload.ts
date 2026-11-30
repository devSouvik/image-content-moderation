/**
 * ============================================================================
 *  Upload endpoint: POST /api/upload
 * ============================================================================
 *
 *  Accepts one image, screens it, and saves it to Azure Blob Storage ONLY if
 *  it passes every check. Rejected images are never saved.
 *
 *  This file only wires the pieces together:
 *    1. Read the image from the request ...... src/http/readImage.ts
 *    2. Screen it (size, type, quality, safety) src/pipeline/screenImage.ts
 *    3. Save it ............................... src/storage/imageStore.ts
 *    4. Reply 201 with what was stored
 *
 *  Any step can throw an AppError. withErrorHandling (src/errors/) turns it
 *  into the standard error response:
 *    { "error": { "code", "message", "details"?, "requestId" } }
 * ============================================================================
 */

import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from '@azure/functions';
import { HTTP } from '../constants';
import { withErrorHandling } from '../errors';
import { readImage, rejectOversizedRequest } from '../http/readImage';
import { screenImage, type ApprovedImage } from '../pipeline/screenImage';
import { saveImage } from '../storage/imageStore';

app.http(HTTP.UPLOAD_ROUTE, {
  methods: ['POST'],
  route: HTTP.UPLOAD_ROUTE, // full path: /api/upload

  // Callers must send the function key in the "x-functions-key" header
  // (or as ?code=...). Running locally with `func start`, no key is needed.
  authLevel: 'function',

  handler: withErrorHandling(uploadImage),
});

async function uploadImage(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  rejectOversizedRequest(request);
  const { buffer, originalName } = await readImage(request);

  // Logged once per request; every later log line and the error response
  // carry the same request id, so a rejection can be traced to its file.
  context.log(`Upload received: ${originalName || 'unnamed'} (${buffer.length} bytes)`);

  const approved = await screenImage(buffer);

  const { blobName, url } = await saveImage({
    buffer,
    contentType: approved.kind.type,
    ext: approved.kind.ext,
    metadata: auditMetadata(approved, originalName),
  });
  context.log(`Stored ${blobName} (${buffer.length} bytes), OpenAI moderation x-request-id: ${approved.moderationRequestId ?? 'none'}`);

  // 201 = created. The URL is private: reading it needs a SAS token or Azure login.
  return {
    status: 201,
    jsonBody: {
      blobName,
      url,
      contentType: approved.kind.type,
      size: buffer.length,
      quality: approved.quality,
      aiQuality: { reason: approved.aiVerdict.reason },
      scores: approved.scores,
    },
  };
}

/**
 * Information saved alongside each stored image, showing why it was allowed.
 * Blob metadata values must be plain ASCII, so free text is URL-encoded.
 */
function auditMetadata(approved: ApprovedImage, originalName?: string | null): Record<string, string> {
  const { width, height, sharpness } = approved.quality;
  return {
    originalname: encodeURIComponent(originalName || ''),
    quality: `${width}x${height},sharpness:${sharpness}`, // e.g. "1200x822,sharpness:416.7"
    moderation: Object.entries(approved.scores).map(([k, v]) => `${k}:${v}`).join(','), // e.g. "sexual:0.0001,violence:0.0005,..."
    moderationrequestid: encodeURIComponent(approved.moderationRequestId ?? ''), // OpenAI's x-request-id, for support cases
    aiquality: encodeURIComponent(approved.aiVerdict.reason), // the vision model's one-sentence verdict
  };
}
