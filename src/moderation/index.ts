/**
 * Content moderation: ask OpenAI (./client.ts), then apply our policy (./policy.ts).
 */

import { config } from '../config';
import { analyzeImage, type Scores } from './client';
import { evaluate, type PolicyResult } from './policy';

export type { Analysis, Scores } from './client';
export type { Violation, PolicyResult } from './policy';
export { evaluate } from './policy';
export { analyzeImage, unscoredImageCategories } from './client';

/** Result of moderating one image. */
export type ModerationResult = PolicyResult & {
  scores: Scores;
  /** OpenAI's id for the call ("x-request-id"), for logs and support cases. */
  requestId?: string | null;
};

/**
 * Check one image for unsafe content.
 *
 * @param buffer    The image bytes.
 * @param mimeType  The detected image type, e.g. "image/png".
 * @returns allowed (true = safe to store), violations (why it was blocked),
 *          scores (score per image category) and OpenAI's request id.
 * @throws ServiceError if OpenAI can't be reached, returns an error, or did
 *         not score the image for every image category.
 */
export async function moderate(buffer: Buffer, mimeType: string): Promise<ModerationResult> {
  const analysis = await analyzeImage(buffer, mimeType, { apiKey: config.moderation.apiKey });
  return { ...evaluate(analysis), scores: analysis.scores, requestId: analysis.requestId };
}
