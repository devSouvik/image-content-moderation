/**
 * ============================================================================
 *  AI image check (Azure OpenAI vision model): quality + restricted content
 * ============================================================================
 *
 *  Two calls, made at the same time, answer two questions (see prompt.ts):
 *    1. Is the TECHNICAL QUALITY good enough? (below)
 *    2. Does the image show RESTRICTED CONTENT that OpenAI moderation does
 *       not cover: weapons, injuries, drugs, tobacco, alcohol, gambling, rude gestures, hate
 *       symbols, or vulgar text written in the image? Which of these block
 *       an upload is set by BLOCKED_CONTENT (src/config.ts).
 *
 *  WHY THIS EXISTS
 *    The free local check (src/image/imageQuality.ts) catches small and
 *    blurry images, but it can't see pixelation or images that were blown up
 *    from a tiny original (e.g. a 135 px logo stretched to 540 px still has
 *    sharp, blocky edges, so its blur score looks fine). A vision model can.
 *
 *  HOW IT WORKS
 *    1. The ORIGINAL image bytes are sent to an Azure OpenAI vision model
 *       deployment (e.g. gpt-5.4-mini). The image is never resized,
 *       cropped or re-encoded before it is sent, so the model judges exactly
 *       what the user uploaded.
 *    2. "detail: original" makes the model look at the image at its real
 *       resolution (it does not shrink it internally first).
 *    3. The model must answer in a fixed JSON format (structured output),
 *       so the answer can be read reliably by code.
 *
 *  FILES
 *    prompt.ts   what the model is told, and the answer format
 *    client.ts   the Azure OpenAI connection
 *    verdict.ts  reading the model's answer
 *
 *  ERRORS
 *    Any error is thrown to the caller, which FAILS CLOSED: if this check
 *    can't run, the image is not stored. Errors keep the SDK's `.status`
 *    (HTTP code) and `.code` fields. Azure's own content filter can refuse to
 *    process an image; that error has code "content_filter".
 * ============================================================================
 */

import { config } from '../config';
import { AI_QUALITY, INTERNAL_MESSAGES } from '../constants';
import { serviceError } from '../errors';
import type { ResponseFormatJSONSchema } from 'openai/resources/shared';
import { getClient } from './client';
import { CONTENT_INSTRUCTIONS, CONTENT_RESPONSE_FORMAT, QUALITY_INSTRUCTIONS, QUALITY_RESPONSE_FORMAT } from './prompt';
import { isContentFilterError, parseContentVerdict, parseQualityVerdict, type AiVerdict } from './verdict';

export { PROBLEMS, CONTENT_FLAGS, type Problem, type ContentFlag } from './prompt';
export {
  parseQualityVerdict, parseContentVerdict, isContentFilterError,
  type AiVerdict, type QualityVerdict, type ContentVerdict,
} from './verdict';

/**
 * Send the image with one set of instructions and return the model's raw answer.
 *
 * @param detail  "original" (real resolution; gpt-5.4 family only) or "high".
 *                Older models (e.g. gpt-4.1) only accept "low" / "high" / "auto".
 */
async function ask(
  buffer: Buffer,
  mimeType: string,
  instructions: string,
  responseFormat: ResponseFormatJSONSchema,
  detail: 'original' | 'high',
): Promise<{ content: string | null | undefined; tokens?: number }> {
  const completion = await getClient().chat.completions.create({
    model: config.aiQuality.deployment, // on Azure, "model" is the DEPLOYMENT name
    temperature: 0, // same image, same answer as far as possible
    max_completion_tokens: AI_QUALITY.MAX_COMPLETION_TOKENS, // caps cost; newer models reject the older "max_tokens" name
    response_format: responseFormat,
    messages: [
      { role: 'system', content: instructions },
      {
        role: 'user',
        content: [
          { type: 'text', text: AI_QUALITY.USER_PROMPT },
          // The ORIGINAL bytes, never resized or re-encoded. `detail` is
          // only how closely the model itself looks at them.
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}`, detail } },
        ],
      },
    ],
  });

  const choice = completion.choices?.[0];

  // Azure's content filter can also cut off the model's answer.
  if (choice?.finish_reason === AI_QUALITY.CONTENT_FILTER_CODE) {
    throw serviceError(INTERNAL_MESSAGES.AI_RESPONSE_FILTERED, { code: AI_QUALITY.CONTENT_FILTER_CODE });
  }
  return { content: choice?.message?.content, tokens: completion.usage?.total_tokens };
}

/**
 * Ask the vision model, in two calls made AT THE SAME TIME:
 *   1. is the image's technical quality good enough?
 *   2. does it show restricted content (weapons, injuries, drugs, tobacco, alcohol, gambling,
 *      rude gestures, hate symbols, vulgar text)?
 * The wait is the slower of the two calls, not both added together.
 *
 * If either call fails, this throws (the pipeline then fails closed). When
 * one call was refused by Azure's content filter, that error is the one
 * thrown, so the upload is reported as a content block, not as an outage.
 *
 * @param buffer    The original image bytes (sent unchanged).
 * @param mimeType  The real image type, e.g. "image/png".
 * @returns Both verdicts, plus the tokens used by both calls (for cost tracking).
 */
export async function judgeQuality(buffer: Buffer, mimeType: string): Promise<AiVerdict & { tokens?: number }> {
  const [quality, content] = await Promise.allSettled([
    ask(buffer, mimeType, QUALITY_INSTRUCTIONS, QUALITY_RESPONSE_FORMAT, AI_QUALITY.IMAGE_DETAIL),
    ask(buffer, mimeType, CONTENT_INSTRUCTIONS, CONTENT_RESPONSE_FORMAT, AI_QUALITY.CONTENT_IMAGE_DETAIL),
  ]);

  const errors = [quality, content].filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => r.reason);
  if (errors.length > 0) {
    throw errors.find(isContentFilterError) ?? errors[0];
  }

  const q = (quality as PromiseFulfilledResult<Awaited<ReturnType<typeof ask>>>).value;
  const c = (content as PromiseFulfilledResult<Awaited<ReturnType<typeof ask>>>).value;
  return {
    ...parseQualityVerdict(q.content),
    ...parseContentVerdict(c.content),
    tokens: (q.tokens ?? 0) + (c.tokens ?? 0) || undefined,
  };
}
