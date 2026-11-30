/**
 * ============================================================================
 *  OpenAI Moderation API client
 * ============================================================================
 *
 *  Sends one image to OpenAI's free moderation model and returns its scores.
 *  It makes no decision: our blocking rules are in ./policy.ts.
 *
 *    Model:  omni-moderation-2024-09-26 (pinned snapshot, see MODERATION.MODEL)
 *    API:    POST https://api.openai.com/v1/moderations
 *    Docs:   https://developers.openai.com/api/docs/guides/moderation
 *    Cost:   free
 *
 *  HOW THE MODEL SCORES AN IMAGE
 *    For each category it returns a score from 0 to 1: how confident it is
 *    that the image contains that kind of content. 0 = clearly not present,
 *    1 = clearly present. For images, only these categories are scored:
 *
 *      sexual                   Sexual / NSFW content
 *      violence                 Death, violence or physical injury
 *      violence/graphic         The same, shown in graphic detail (e.g. gore)
 *      self-harm                Depictions of self-harm, such as cutting or suicide
 *      self-harm/intent         Self-harm the person shows they intend to do
 *      self-harm/instructions   Instructions or encouragement for self-harm
 *
 *    The other categories (hate, harassment, illicit, sexual/minors) work on
 *    text only. For an image on its own they always score 0.
 *
 *  CHECKS ON THE ANSWER (fail closed)
 *    OpenAI lists, per category, which inputs were scored
 *    ("category_applied_input_types"). If any image category above does not
 *    list "image", the image was not really checked (all its scores would read
 *    0 and it would pass), so we throw instead of returning a result.
 *
 *  REQUEST ID
 *    Every OpenAI response carries an "x-request-id" header. It is returned
 *    with the result and added to every error, so a call can be quoted to
 *    OpenAI support.
 *
 *  Plain fetch is used instead of an SDK: the call is simple, and errors are
 *  handled explicitly by checking res.ok and keeping the HTTP status.
 *
 *  NOTE: the model is pinned to a dated snapshot. Before moving to a newer
 *  one, re-check the thresholds with `npm run score`.
 * ============================================================================
 */

import { INTERNAL_MESSAGES, MODERATION } from '../constants';
import { serviceError } from '../errors';

/** Score per category, from 0 to 1. */
export type Scores = Record<string, number>;

/** OpenAI's result for one image. */
export interface Analysis {
  /** OpenAI's own overall yes/no verdict. */
  flagged: boolean;
  /** OpenAI's own yes/no verdict per category. */
  categories: Record<string, boolean>;
  /** Score per image category, rounded to 4 decimals. */
  scores: Scores;
  /** OpenAI's id for this call ("x-request-id" header), if it sent one. */
  requestId?: string | null;
}

/** One result in OpenAI's JSON response (the parts we read). */
export interface ModerationResultBody {
  flagged?: boolean;
  categories?: Record<string, boolean>;
  category_scores?: Record<string, number>;
  /** Per category, which input types were scored, e.g. { "violence": ["image"] }. */
  category_applied_input_types?: Record<string, string[]>;
}

/** The parts of OpenAI's JSON response we read. */
interface ModerationResponse {
  results?: ModerationResultBody[];
  error?: { message?: string; code?: string };
}

/**
 * Send one image to OpenAI and return its moderation result.
 *
 * @param buffer    The image bytes.
 * @param mimeType  The real image type, e.g. "image/png"
 *                  (from detectImageType, not from the client).
 * @param opts.apiKey     OpenAI API key.
 * @param opts.timeoutMs  Give up if OpenAI takes longer than this (default MODERATION.TIMEOUT_MS).
 *
 * @throws ServiceError if the call fails, or if OpenAI did not score the
 *         image for every image category. Its .status is the HTTP status
 *         (400 bad image, 401 bad key, 429 rate limited, 5xx OpenAI problem),
 *         .code is OpenAI's error code, if any, and .requestId is OpenAI's
 *         "x-request-id".
 */
export async function analyzeImage(
  buffer: Buffer,
  mimeType: string,
  { apiKey, timeoutMs = MODERATION.TIMEOUT_MS }: { apiKey?: string; timeoutMs?: number },
): Promise<Analysis> {
  const res = await fetch(MODERATION.API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: MODERATION.MODEL,
      // The image is sent inside the request as a "data URL"
      // (data:image/png;base64,....). It never has to be stored or made
      // public before it is checked.
      input: [{ type: 'image_url', image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}` } }],
    }),
    // Stop waiting if OpenAI is slow, rather than hanging the upload.
    signal: AbortSignal.timeout(timeoutMs),
  });

  const requestId = res.headers.get(MODERATION.REQUEST_ID_HEADER);
  // Added to every error message, so the id appears in the logs.
  const idNote = requestId ? ` (${MODERATION.REQUEST_ID_HEADER}: ${requestId})` : '';

  // Read the JSON body. On errors OpenAI sends { error: { message, code } }.
  // If the body isn't JSON at all (e.g. a proxy error page), use an empty object.
  const body = (await res.json().catch(() => ({}))) as ModerationResponse;

  if (!res.ok) {
    throw serviceError(`OpenAI moderation error ${res.status}: ${body?.error?.message || res.statusText}${idNote}`, {
      status: res.status,
      code: body?.error?.code,
      requestId,
    });
  }

  // We sent one input (the image), so there is exactly one result.
  const result = body.results?.[0];
  if (!result) {
    throw serviceError(`${INTERNAL_MESSAGES.MODERATION_NO_RESULT}${idNote}`, { status: 502, requestId });
  }

  // Fail closed if the image was not scored for every image category.
  const notScored = unscoredImageCategories(result);
  if (notScored.length > 0) {
    throw serviceError(`${INTERNAL_MESSAGES.MODERATION_IMAGE_NOT_SCORED}: ${notScored.join(', ')}${idNote}`, {
      status: 502,
      requestId,
    });
  }

  // Keep only the image categories, rounded to 4 decimals so they're
  // easy to read in logs, API responses and stored metadata.
  const scores: Scores = Object.fromEntries(
    MODERATION.IMAGE_CATEGORIES.map((c) => [c, Math.round((result.category_scores?.[c] ?? 0) * 10000) / 10000]),
  );

  return { flagged: Boolean(result.flagged), categories: result.categories || {}, scores, requestId };
}

/**
 * The image categories OpenAI did NOT score on the image, according to
 * "category_applied_input_types". Empty when the image was fully checked.
 * A missing field counts as not scored (fail closed).
 *
 * @param result  One result from OpenAI's moderation response.
 */
export function unscoredImageCategories(result: ModerationResultBody): string[] {
  return MODERATION.IMAGE_CATEGORIES.filter(
    (c) => !result.category_applied_input_types?.[c]?.includes(MODERATION.IMAGE_INPUT_TYPE),
  );
}
