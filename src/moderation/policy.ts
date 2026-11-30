/**
 * ============================================================================
 *  Our moderation policy: when is an image blocked?
 * ============================================================================
 *
 *  An image is BLOCKED if either:
 *    a) any score is at or above our threshold for that category, or
 *    b) OpenAI itself marks the image as "flagged" (can be switched off).
 *  Rule (b) means our thresholds can only make the check stricter than
 *  OpenAI's built-in defaults, never more lenient.
 *
 *  Thresholds are app settings (see src/config.ts). Calibration from real
 *  tests (November 2026):
 *    safe test image       -> every score below 0.001   (allowed)
 *    knife attack photo    -> violence 0.834            (blocked)
 *    gore image            -> violence 0.767,
 *                             violence/graphic 0.717     (blocked)
 *
 *  Pure logic: no network calls, so it is easy to unit-test.
 * ============================================================================
 */

import { config } from '../config';
import { MODERATION } from '../constants';
import type { Analysis } from './client';

/** One reason an image was blocked, e.g. { category: 'violence', score: 0.834, threshold: 0.4 }. */
export interface Violation {
  category: string;
  score: number | null;
  /** Our threshold, or "openai-flagged" when OpenAI's own verdict (rule b) caused the block. */
  threshold: number | typeof MODERATION.FLAGGED_BY_OPENAI;
}

/** Our decision about one image. */
export interface PolicyResult {
  /** true if the image may be stored. */
  allowed: boolean;
  /** Each reason it was blocked (empty if allowed). */
  violations: Violation[];
}

/**
 * Decide whether an image is allowed, based on OpenAI's result.
 *
 * @param analysis    OpenAI's result for the image.
 * @param limits      Block thresholds per category (defaults to the app settings).
 * @param useFlagged  Also block when OpenAI flags it (defaults to the app setting).
 */
export function evaluate(
  analysis: Analysis,
  limits: Record<string, number> = config.moderation.thresholds,
  useFlagged: boolean = config.moderation.blockOnFlagged,
): PolicyResult {
  // Rule (a): every category whose score reached our threshold.
  const violations: Violation[] = Object.entries(limits)
    .filter(([category, threshold]) => (analysis.scores[category] ?? 0) >= threshold)
    .map(([category, threshold]) => ({ category, score: analysis.scores[category], threshold }));

  // Rule (b): categories OpenAI flagged that rule (a) hasn't already listed.
  if (useFlagged && analysis.flagged) {
    for (const [category, isFlagged] of Object.entries(analysis.categories)) {
      if (isFlagged && !violations.some((v) => v.category === category)) {
        violations.push({ category, score: analysis.scores[category] ?? null, threshold: MODERATION.FLAGGED_BY_OPENAI });
      }
    }
  }

  return { allowed: violations.length === 0, violations };
}
