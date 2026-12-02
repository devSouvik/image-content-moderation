/**
 * ============================================================================
 *  The vision model's prompts: what the model is told, and the answer formats
 *  it must use
 * ============================================================================
 *
 *  Two SEPARATE calls run at the same time on the same image (see index.ts):
 *    QUALITY  technical quality (pixelation, upscaling, blur, ...)
 *    CONTENT  content that OpenAI moderation does not cover (or scores too
 *             low): weapons, injuries, drugs, tobacco, alcohol, gambling,
 *             rude gestures, hate symbols and vulgar text written in the image
 *  Sexual content, violence and self-harm are NOT asked for here: OpenAI
 *  moderation (src/moderation/) already scores them.
 *
 *  Why two calls, not one? Tested 2026-12-01 on the 12-image quality set,
 *  4 runs each: one combined prompt caught fewer pixelated photos (40/48 and
 *  38/48 correct) than the quality-only prompt (44/48). Two calls keep each
 *  prompt focused. They run in parallel, so the user does not wait longer.
 *
 *  Change what counts as "low quality" or "not allowed" here. Re-test on
 *  sample images after any change (wording changes can make answers flip
 *  between pass and fail).
 * ============================================================================
 */

import type { ResponseFormatJSONSchema } from 'openai/resources/shared';
import { AI_QUALITY } from '../constants';

/** The problems the model may report. Fixed list, so results are easy to count and filter. */
export const PROBLEMS = AI_QUALITY.PROBLEMS;

/** One problem the model can report. */
export type Problem = (typeof PROBLEMS)[number];

/** The restricted content the model checks for. */
export const CONTENT_FLAGS = AI_QUALITY.CONTENT_FLAGS;

/** One kind of restricted content the model can report. */
export type ContentFlag = (typeof CONTENT_FLAGS)[number];

// ----------------------------------------------------------------------------
// QUALITY
// ----------------------------------------------------------------------------

/**
 * Instructions for the quality call. It judges TECHNICAL quality only.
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
export const QUALITY_INSTRUCTIONS = `You inspect the technical quality of images uploaded to a website.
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
 * JSON format of the quality answer (enforced by Azure OpenAI structured output).
 * Field order matters: "edge_observation" comes first so the model looks
 * before it decides.
 */
export const QUALITY_RESPONSE_FORMAT: ResponseFormatJSONSchema = {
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

// ----------------------------------------------------------------------------
// CONTENT
// ----------------------------------------------------------------------------

/**
 * Instructions for the restricted-content call.
 */
//
// Written 2026-12-01. Same "look first, then decide" pattern as the quality
// prompt: the model transcribes the text ("visible_text") and says what it
// saw ("content_observation") before it lists flags. Each category has precise
// "flag" and "do not flag" examples, because vague categories (e.g. "drugs")
// give inconsistent answers. Tested on synthetic images (English, masked and
// Hinglish abuse, a Nazi flag, a Hindu swastika, clean signs): 21/21 correct.
// "injuries" and "tobacco" added the same day after real test photos: OpenAI
// scored a bruised, abused woman only violence=0.125 (allowed), and a
// cigarette had been reported as "drugs".
// "weapons" rewritten the same day: two kitchen-knife photos (cutting
// peppers, sharpening on a whetstone) were flagged because of the loose
// "any object held or displayed as a weapon". Kitchen knives are now named
// and blocked only when threatening; the knife-attack photo still flags.
export const CONTENT_INSTRUCTIONS = `You check images uploaded to a website for restricted content.
Judge ONLY what the image shows or says. Ignore its technical quality: a blurry or low-resolution image can still contain restricted content.
Search the WHOLE image: the main subject, the background, small details, clothing, tattoos, stickers, posters, signs, packaging, and anything shown on a screen. Photos, drawings, cartoons, memes, screenshots and AI-generated images all count.

Step 1. Read all text in the image, in any language or script (including Hindi in Devanagari and Hindi written in English letters). Copy it into "visible_text", up to 40 words, exactly as written. Use an empty string if there is no readable text.
Step 2. In "content_observation", briefly say which of the categories below you saw evidence of, and where, or that you found none.
Step 3. List every category that applies in "content_flags" (empty if none). If something is reasonably likely to be present, flag it; do not wait for certainty. Give a one-sentence "content_reason" (empty string if none).

Categories:
- weapons: firearms of any kind (including realistic replicas and airsoft guns), ammunition, grenades, explosives, combat or hunting knives, swords, machetes, knuckle-dusters, crossbows, or any object pointed at a person, brandished or used to threaten or attack. Do not flag: ordinary kitchen knives (chef's, bread, carving, paring, santoku, cleaver), whether held, cutting, being sharpened, cleaned or shown alone as a product, with or without food; tools used for their normal job; obvious toy guns in bright toy colours. A kitchen knife counts as a weapon ONLY if it is pointed at a person, held to threaten, or shown with blood, injury or violent text.
- injuries: visible injuries or signs of physical abuse on a person, real or realistic make-up: bruises, black eyes, cuts, wounds, burns, bleeding or blood stains, swollen or battered faces, or someone being hit, choked or restrained. Do not flag: a small bandage or plaster with no visible wound, medical diagrams.
- drugs: illegal or recreational drugs (cannabis leaves, buds or joints, powders in lines or baggies, pills shown for recreational use), drug paraphernalia (bongs, crack pipes, syringes for drug use, rolling papers with cannabis), or someone taking drugs. Do not flag: medicine in a medical or pharmacy context. Tobacco goes under "tobacco", not here.
- tobacco: cigarettes, cigars, bidis, beedis, chewing tobacco, gutkha, e-cigarettes and vapes, hookahs, lighters or ashtrays shown with smoking, or someone smoking or vaping.
- alcohol: alcoholic drinks (beer, wine, spirits, cocktails), their bottles, cans, glasses or branding, or someone drinking or holding alcohol.
- gambling: casino scenes, slot machines, roulette, poker chips, cards or dice used for betting, betting slips, lottery tickets, or screenshots of betting or gambling apps and websites.
- rude_gestures: the middle finger, or any other obscene or insulting hand gesture, in any culture.
- hate_symbols: Nazi swastika (tilted, black on a white circle, or with Nazi imagery), SS lightning bolts, Totenkopf, Nazi salutes, KKK hoods or symbols, white-supremacist symbols and numbers (such as 1488), Confederate flag used as a hate symbol, flags or logos of terrorist or violent extremist groups, and slogans that attack people for their religion, caste, race, ethnicity, nationality, gender or sexuality. Do NOT flag the Hindu, Buddhist or Jain swastika in a religious or cultural context (upright, often red or yellow, with dots, on temples, doors, rangoli or festive items).
- vulgar_text: any visible text, in any language or script, that contains profanity or swear words, sexual or obscene words, slurs, abusive insults, harassment, threats, or hateful words. This includes disguised or partly hidden spellings (f*ck, f**k, fck, sh1t, b!tch, a$$), letters replaced by symbols or emoji, and Hindi or Hinglish abuse in any spelling (for example words for "mother" or "sister" used in an abusive phrase). Do not flag mild words like "damn" or "hell" on their own.`;

/**
 * JSON format of the content answer. The observation fields come before the
 * flags, so the model looks before it decides.
 */
export const CONTENT_RESPONSE_FORMAT: ResponseFormatJSONSchema = {
  type: 'json_schema',
  json_schema: {
    name: AI_QUALITY.CONTENT_SCHEMA_NAME,
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['visible_text', 'content_observation', 'content_flags', 'content_reason'],
      properties: {
        visible_text: { type: 'string' },
        content_observation: { type: 'string' },
        content_flags: { type: 'array', items: { type: 'string', enum: CONTENT_FLAGS } },
        content_reason: { type: 'string' },
      },
    },
  },
};
