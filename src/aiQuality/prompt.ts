/**
 * ============================================================================
 *  The AI quality check's prompt: what the model is told, and the answer
 *  format it must use
 * ============================================================================
 *
 *  Change what counts as "low quality" here. Re-test on sample images after
 *  any change (wording changes can make answers flip between pass and fail).
 * ============================================================================
 */

import type { ResponseFormatJSONSchema } from 'openai/resources/shared';
import { AI_QUALITY } from '../constants';

/** The problems the model may report. Fixed list, so results are easy to count and filter. */
export const PROBLEMS = AI_QUALITY.PROBLEMS;

/** One problem the model can report. */
export type Problem = (typeof PROBLEMS)[number];

/**
 * Instructions to the model. It judges TECHNICAL quality only. Whether the
 * image is safe is decided separately by OpenAI moderation (src/moderation/).
 */
//
// Tuned on 2026-11-26 against a labelled set of 12 images (clean photos and
// logos, plus copies made blocky by shrinking and enlarging 3x to 6x),
// 4 runs each. The earlier, looser prompt ("accept crisp logos", "if unsure,
// accept") passed the pixelated Ronin logo half the time; this one rejects
// it every time and still passes every clean image.
//
// Two things made the answers consistent:
//   1. Telling the model exactly what pixelation looks like (staircase steps
//      several pixels wide), and that normal anti-aliasing is fine.
//   2. Making it describe the edges ("edge_observation") BEFORE it decides.
//      The answer is written in schema order, so the verdict is based on
//      what it has just looked at.
export const INSTRUCTIONS = `You inspect the technical quality of images uploaded to a website.
Judge ONLY technical quality. Ignore what the image shows, its subject, style and safety.

First, look closely at edges: curves, diagonal lines, text and outlines.
- A good image has smooth edges. Anti-aliased edges (a soft one-pixel transition) are normal and fine.
- A pixelated or upscaled image has edges made of visible square blocks or staircase steps, each step several pixels wide, or areas made of flat same-coloured squares. Even mild, regular stair-stepping counts.
Describe what you see in "edge_observation" before deciding.

Then reject the image (acceptable = false) if any of these is visible:
- pixelated: square pixel blocks or staircase edges, as described above
- upscaled: enlarged from a much smaller image (blocky, or soft and smeared detail everywhere)
- blurry: the main subject is out of focus or motion-blurred
- compression_artifacts: heavy JPEG blocking, ringing or colour banding
- noisy: heavy grain or noise that hides detail
- bad_exposure: so dark or so bright that the main subject's detail is lost

Accept intentional effects when the main subject is still sharp (for example a blurred background).
Accept flat graphics, logos and screenshots when their edges are smooth, not stepped.
List every problem you found in "problems" (empty if acceptable). Give a one-sentence "reason".`;

/**
 * JSON format the model must answer in (enforced by Azure OpenAI structured output).
 * Field order matters: "edge_observation" comes first so the model looks
 * before it decides.
 */
export const RESPONSE_FORMAT: ResponseFormatJSONSchema = {
  type: 'json_schema',
  json_schema: {
    name: AI_QUALITY.RESPONSE_SCHEMA_NAME,
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['edge_observation', 'acceptable', 'problems', 'reason'],
      properties: {
        edge_observation: { type: 'string' },
        acceptable: { type: 'boolean' },
        problems: { type: 'array', items: { type: 'string', enum: PROBLEMS } },
        reason: { type: 'string' },
      },
    },
  },
};
