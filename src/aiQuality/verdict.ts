/**
 * Reading the AI quality model's answer.
 * Pure logic: no network calls, so it is easy to unit-test.
 */

import { AI_QUALITY, INTERNAL_MESSAGES } from '../constants';
import type { ServiceError } from '../errors';
import { PROBLEMS, type Problem } from './prompt';

/** The model's verdict on one image. */
export interface AiVerdict {
  /** true if the image's technical quality is good enough to store. */
  acceptable: boolean;
  /** What is wrong with it (empty if acceptable). */
  problems: Problem[];
  /** One-sentence explanation from the model. */
  reason: string;
}

/**
 * Read the model's JSON answer and check it has the expected shape.
 * Throws if the answer is missing or malformed (the pipeline then fails closed).
 *
 * @param content  The model's reply text (JSON).
 */
export function parseVerdict(content: string | null | undefined): AiVerdict {
  let data: { acceptable?: unknown; problems?: unknown; reason?: unknown };
  try {
    data = JSON.parse(content ?? '');
  } catch {
    throw new Error(INTERNAL_MESSAGES.AI_INVALID_JSON);
  }
  if (typeof data?.acceptable !== 'boolean' || !Array.isArray(data.problems)) {
    throw new Error(INTERNAL_MESSAGES.AI_UNEXPECTED_ANSWER);
  }
  return {
    acceptable: data.acceptable,
    problems: data.problems.filter((p): p is Problem => (PROBLEMS as readonly unknown[]).includes(p)),
    reason: String(data.reason || ''),
  };
}

/** Azure content-filter error codes (see AI_QUALITY.CONTENT_FILTER_CODES in src/constants.ts). */
const CONTENT_FILTER_CODES: ReadonlySet<string> = new Set(AI_QUALITY.CONTENT_FILTER_CODES);

/** True if Azure's content filter refused to process the image (or the answer). */
export const isContentFilterError = (err: unknown): boolean => {
  const code = (err as ServiceError | undefined)?.code;
  return typeof code === 'string' && CONTENT_FILTER_CODES.has(code);
};
