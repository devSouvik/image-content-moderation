/**
 * ============================================================================
 *  AI image quality check (Azure OpenAI vision model)
 * ============================================================================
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
import { getClient } from './client';
import { INSTRUCTIONS, RESPONSE_FORMAT } from './prompt';
import { parseVerdict, type AiVerdict } from './verdict';

export { PROBLEMS, type Problem } from './prompt';
export { parseVerdict, isContentFilterError, type AiVerdict } from './verdict';

/**
 * Ask the vision model whether the image's quality is good enough.
 *
 * @param buffer    The original image bytes (sent unchanged).
 * @param mimeType  The real image type, e.g. "image/png".
 * @returns The verdict, plus the tokens used (for cost tracking).
 */
export async function judgeQuality(buffer: Buffer, mimeType: string): Promise<AiVerdict & { tokens?: number }> {
  const completion = await getClient().chat.completions.create({
    model: config.aiQuality.deployment, // on Azure, "model" is the DEPLOYMENT name
    temperature: 0, // same image, same answer as far as possible
    max_completion_tokens: AI_QUALITY.MAX_COMPLETION_TOKENS, // caps cost; newer models reject the older "max_tokens" name
    response_format: RESPONSE_FORMAT,
    messages: [
      { role: 'system', content: INSTRUCTIONS },
      {
        role: 'user',
        content: [
          { type: 'text', text: AI_QUALITY.USER_PROMPT },
          // detail "original": the model looks at the image at its real
          // resolution instead of shrinking it first, so small pixel steps
          // stay visible. Supported by the gpt-5.4 model family; older
          // models (e.g. gpt-4.1) only accept "low" / "high" / "auto".
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}`, detail: AI_QUALITY.IMAGE_DETAIL } },
        ],
      },
    ],
  });

  const choice = completion.choices?.[0];

  // Azure's content filter can also cut off the model's answer.
  if (choice?.finish_reason === AI_QUALITY.CONTENT_FILTER_CODE) {
    throw serviceError(INTERNAL_MESSAGES.AI_RESPONSE_FILTERED, { code: AI_QUALITY.CONTENT_FILTER_CODE });
  }

  return { ...parseVerdict(choice?.message?.content), tokens: completion.usage?.total_tokens };
}
