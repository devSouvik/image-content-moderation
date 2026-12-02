/**
 * Reading the vision model's answers (the quality call and the content call).
 * Pure logic: no network calls, so it is easy to unit-test.
 */

import { AI_QUALITY, INTERNAL_MESSAGES } from '../constants';
import type { ServiceError } from '../errors';
import { CONTENT_FLAGS, PROBLEMS, type ContentFlag, type Problem } from './prompt';

/** The quality call's verdict on one image. */
export interface QualityVerdict {
  /** true if the image's technical quality is good enough to store. */
  acceptable: boolean;
  /** What is wrong with it (empty if acceptable). */
  problems: Problem[];
  /** One-sentence explanation of the quality verdict. */
  reason: string;
}

/** The content call's verdict on one image. */
export interface ContentVerdict {
  /** Restricted content the model found (empty if none). Which flags block an upload is a setting (BLOCKED_CONTENT). */
  contentFlags: ContentFlag[];
  /** One-sentence explanation of the content flags (empty if none). */
  contentReason: string;
  /** Text the model read in the image (up to ~40 words; empty if none). Logged, never returned to the caller. */
  visibleText: string;
}

/** Both verdicts on one image. */
export type AiVerdict = QualityVerdict & ContentVerdict;

/** Keep only the items that are on a fixed list. */
const onList = <T extends string>(items: unknown[], allowed: readonly T[]): T[] =>
  items.filter((i): i is T => (allowed as readonly unknown[]).includes(i));

/** Parse a model answer as a JSON object. Throws if it isn't JSON. */
function parseJson(content: string | null | undefined): Record<string, unknown> {
  try {
    return JSON.parse(content ?? '') ?? {};
  } catch {
    throw new Error(INTERNAL_MESSAGES.AI_INVALID_JSON);
  }
}

/**
 * Read the quality call's JSON answer and check it has the expected shape.
 * Throws if the answer is missing or malformed (the pipeline then fails closed).
 *
 * @param content  The model's reply text (JSON).
 */
export function parseQualityVerdict(content: string | null | undefined): QualityVerdict {
  const data = parseJson(content);
  if (typeof data.acceptable !== 'boolean' || !Array.isArray(data.problems)) {
    throw new Error(INTERNAL_MESSAGES.AI_UNEXPECTED_ANSWER);
  }
  return {
    acceptable: data.acceptable,
    problems: onList(data.problems, PROBLEMS),
    reason: String(data.reason || ''),
  };
}

/**
 * Read the content call's JSON answer and check it has the expected shape.
 * Throws if the answer is missing or malformed: an image must never pass
 * because the content check's answer was absent (the pipeline fails closed).
 *
 * @param content  The model's reply text (JSON).
 */
export function parseContentVerdict(content: string | null | undefined): ContentVerdict {
  const data = parseJson(content);
  if (!Array.isArray(data.content_flags)) {
    throw new Error(INTERNAL_MESSAGES.AI_UNEXPECTED_ANSWER);
  }
  return {
    contentFlags: onList(data.content_flags, CONTENT_FLAGS),
    contentReason: String(data.content_reason || ''),
    visibleText: String(data.visible_text || ''),
  };
}

/** Azure content-filter error codes (see AI_QUALITY.CONTENT_FILTER_CODES in src/constants.ts). */
const CONTENT_FILTER_CODES: ReadonlySet<string> = new Set(AI_QUALITY.CONTENT_FILTER_CODES);

/** True if Azure's content filter refused to process the image (or the answer). */
export const isContentFilterError = (err: unknown): boolean => {
  const code = (err as ServiceError | undefined)?.code;
  return typeof code === 'string' && CONTENT_FILTER_CODES.has(code);
};
