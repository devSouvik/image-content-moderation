/**
 * ============================================================================
 *  The screening pipeline: is this image allowed to be stored?
 * ============================================================================
 *
 *  Runs every check on an uploaded image, in order. Each check can stop the
 *  pipeline by throwing an AppError (codes in src/errors/appError.ts):
 *
 *    1. Size (max 15 MB) ................................ 400 EMPTY_BODY / 413 PAYLOAD_TOO_LARGE
 *    2. Real, supported image type (from its bytes) ...... 415 UNSUPPORTED_MEDIA_TYPE
 *    3. Free local quality check: resolution, blur ....... 422 QUALITY_TOO_LOW / IMAGE_UNREADABLE
 *    4. Two AI checks, run AT THE SAME TIME:
 *         a. OpenAI moderation: is it safe? .............. 422 CONTENT_BLOCKED
 *                                                          502 MODERATION_UNAVAILABLE
 *         b. Azure OpenAI vision:
 *              restricted content (weapons, injuries, drugs, tobacco,
 *              alcohol, gambling, rude gestures, hate
 *              symbols, vulgar text)? .................... 422 CONTENT_BLOCKED
 *              good quality? ............................. 422 QUALITY_TOO_LOW
 *                                                          502 QUALITY_CHECK_UNAVAILABLE
 *
 *  Steps 1-3 are free and fast, so most bad uploads are rejected before any
 *  paid AI call. The two AI checks run in parallel, so the wait is the slower
 *  of the two, not both added together.
 *
 *  SAFETY RULE: "FAIL CLOSED"
 *    If either AI service can't be reached or returns an error, the image is
 *    rejected. We never approve an image that hasn't been fully checked.
 *
 *  This module knows nothing about HTTP or storage, so it can be reused (e.g.
 *  by a queue-triggered function) and tested on its own.
 * ============================================================================
 */

import { AI_QUALITY, MAX_UPLOAD_BYTES, MODERATION } from '../constants';
import { AppError, type ServiceError } from '../errors';
import { detectImageType, type ImageKind } from '../image/imageType';
import { checkQuality, type Quality } from '../image/imageQuality';
import { moderate, type ModerationResult } from '../moderation';
import { judgeQuality, isContentFilterError, type AiVerdict, type ContentFlag } from '../aiQuality';
import { config } from '../config';

/** Everything known about an image that passed every check. */
export interface ApprovedImage {
  /** Real format, from the file's bytes. */
  kind: ImageKind;
  /** Local quality measurements. */
  quality: Quality;
  /** Moderation scores per category. */
  scores: ModerationResult['scores'];
  /** OpenAI's id for the moderation call ("x-request-id"), for support cases. */
  moderationRequestId?: string | null;
  /** The AI quality model's verdict. */
  aiVerdict: AiVerdict;
}

/**
 * Run every check on an image.
 *
 * @param buffer  The uploaded bytes, exactly as received.
 * @returns What was learned about the image, if it passed every check.
 * @throws AppError for the first check that fails.
 */
export async function screenImage(buffer: Buffer): Promise<ApprovedImage> {
  checkSize(buffer);
  const kind = checkType(buffer);
  const quality = await checkLocalQuality(buffer);

  // Both AI checks receive the original, unchanged image bytes.
  // allSettled waits for both and never throws; each result is either
  // { status: 'fulfilled', value } or { status: 'rejected', reason: error }.
  const [safety, aiQuality] = await Promise.allSettled([
    moderate(buffer, kind.type),
    judgeQuality(buffer, kind.type),
  ]);

  // Safety is handled first, so an unsafe image is always reported as a
  // policy block, whatever the quality model said.
  const moderation = checkSafety(safety);
  const aiVerdict = checkAiQuality(aiQuality, moderation, quality);

  return { kind, quality, scores: moderation.scores, moderationRequestId: moderation.requestId, aiVerdict };
}

// ----------------------------------------------------------------------------
// The individual checks
// ----------------------------------------------------------------------------

/** Step 1: not empty, and at most 15 MB. */
function checkSize(buffer: Buffer): void {
  if (!buffer.length) throw new AppError('EMPTY_BODY');
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new AppError('PAYLOAD_TOO_LARGE', { maxBytes: MAX_UPLOAD_BYTES, sizeBytes: buffer.length });
  }
}

/**
 * Step 2: a real image in a supported format.
 * We look at the file's actual bytes, not its name or the Content-Type the
 * client sent, because both can be faked. (Example: an AVIF image renamed to
 * "photo.jpeg" is caught here.)
 */
function checkType(buffer: Buffer): ImageKind {
  const kind = detectImageType(buffer);
  if (!kind) throw new AppError('UNSUPPORTED_MEDIA_TYPE');
  return kind;
}

/** Step 3: resolution and blur. Rules and thresholds: see src/image/imageQuality.ts. */
async function checkLocalQuality(buffer: Buffer): Promise<Quality> {
  let result: Awaited<ReturnType<typeof checkQuality>>;
  try {
    result = await checkQuality(buffer);
  } catch (err) {
    // The bytes look like an image but can't be decoded (corrupt or truncated file).
    throw new AppError('IMAGE_UNREADABLE', undefined, { cause: err });
  }
  if (!result.ok) {
    throw new AppError('QUALITY_TOO_LOW', { problems: result.problems, quality: result.quality });
  }
  return result.quality;
}

/** Step 4a: OpenAI moderation result. */
export function checkSafety(result: PromiseSettledResult<ModerationResult>): ModerationResult {
  if (result.status === 'rejected') {
    const err = result.reason as ServiceError;
    // HTTP 400 from OpenAI means the image itself was invalid (corrupt,
    // animated GIF, etc.), so we tell the caller it was rejected.
    if (err.status === 400) throw new AppError('IMAGE_UNREADABLE', undefined, { cause: err });
    // Anything else is a problem on our side: wrong key, rate limit (429),
    // service outage (5xx) or timeout. FAIL CLOSED.
    throw new AppError('MODERATION_UNAVAILABLE', undefined, { cause: err });
  }

  const moderation = result.value;
  if (!moderation.allowed) {
    // The response says which categories caused the block, and all scores.
    // OpenAI's request id goes in the cause: it is logged, never returned.
    throw new AppError(
      'CONTENT_BLOCKED',
      { violations: moderation.violations, scores: moderation.scores },
      { cause: new Error(`OpenAI moderation verdict (${MODERATION.REQUEST_ID_HEADER}: ${moderation.requestId ?? 'none'})`) },
    );
  }
  return moderation;
}

/**
 * Step 4b: Azure OpenAI vision result (restricted content, then quality).
 *
 * @param blocked  Content flags that block an upload (default: the BLOCKED_CONTENT setting).
 */
export function checkAiQuality(
  result: PromiseSettledResult<AiVerdict>,
  moderation: ModerationResult,
  quality: Quality,
  blocked: readonly ContentFlag[] = config.aiQuality.blockedContent,
): AiVerdict {
  if (result.status === 'rejected') {
    const err = result.reason as ServiceError;
    // Azure's own content filter refused the image. Moderation passed it,
    // but we still treat this as a content block.
    if (isContentFilterError(err)) {
      throw new AppError('CONTENT_BLOCKED', { violations: [{ category: AI_QUALITY.CONTENT_FILTER_CATEGORY }], scores: moderation.scores }, { cause: err });
    }
    // Other HTTP 400s mean Azure OpenAI couldn't accept the image file.
    if (err.status === 400) throw new AppError('IMAGE_UNREADABLE', undefined, { cause: err });
    // Not configured, wrong key, rate limit, outage, timeout, bad answer. FAIL CLOSED.
    throw new AppError('QUALITY_CHECK_UNAVAILABLE', undefined, { cause: err });
  }

  const verdict = result.value;

  // Restricted content is checked before quality, so an image that is both
  // blurry and shows e.g. a weapon is reported as a content block.
  const found = verdict.contentFlags.filter((flag) => blocked.includes(flag));
  if (found.length > 0) {
    throw new AppError(
      'CONTENT_BLOCKED',
      {
        violations: found.map((category) => ({ category, detectedBy: AI_QUALITY.CONTENT_DETECTED_BY })),
        reason: verdict.contentReason,
        scores: moderation.scores,
      },
      // The text read from the image is logged with the warning (it may be
      // abusive, so it is never sent back to the caller).
      { cause: new Error(`Vision model content check. visible_text: ${JSON.stringify(verdict.visibleText)}`) },
    );
  }

  if (!verdict.acceptable) {
    throw new AppError('QUALITY_TOO_LOW', { problems: verdict.problems, reason: verdict.reason, quality });
  }
  return verdict;
}
