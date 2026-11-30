/**
 * Unit tests for the screening pipeline's states (src/pipeline/screenImage.ts).
 * Run with `npm test`. No network or keys needed.
 *
 * 1. The early, local steps (size, type, local quality): each failure ends
 *    in the right error code before any AI service is called.
 * 2. Every combination of the two parallel AI results (moderation x quality
 *    model): 4 x 6 = 24 cases, each checked against the expected outcome.
 */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { AppError, serviceError } from '../src/errors';
import { screenImage, checkSafety, checkAiQuality } from '../src/pipeline/screenImage';
import type { ModerationResult } from '../src/moderation';
import type { AiVerdict } from '../src/aiQuality';

const sample = (name: string): Buffer => fs.readFileSync(path.join(__dirname, '..', 'test-images', name));

/** The error code a promise or function ends with, or "PASS". */
async function outcome(fn: () => unknown): Promise<string> {
  try {
    await fn();
    return 'PASS';
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err; // anything else is a bug: the pipeline must only throw AppErrors
  }
}

// --- 1. Early, local steps -----------------------------------------------------

test('empty upload -> EMPTY_BODY', async () => {
  assert.strictEqual(await outcome(() => screenImage(Buffer.alloc(0))), 'EMPTY_BODY');
});

test('upload over 15 MB -> PAYLOAD_TOO_LARGE', async () => {
  assert.strictEqual(await outcome(() => screenImage(Buffer.alloc(15 * 1024 * 1024 + 1))), 'PAYLOAD_TOO_LARGE');
});

test('not an image -> UNSUPPORTED_MEDIA_TYPE', async () => {
  assert.strictEqual(await outcome(() => screenImage(sample('fake.png'))), 'UNSUPPORTED_MEDIA_TYPE');
});

test('valid PNG header but corrupt data -> IMAGE_UNREADABLE', async () => {
  const corrupt = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
  assert.strictEqual(await outcome(() => screenImage(corrupt)), 'IMAGE_UNREADABLE');
});

test('blurry image -> QUALITY_TOO_LOW (before any AI call)', async () => {
  assert.strictEqual(await outcome(() => screenImage(sample('blurry.jpg'))), 'QUALITY_TOO_LOW');
});

test('low-resolution image -> QUALITY_TOO_LOW (before any AI call)', async () => {
  assert.strictEqual(await outcome(() => screenImage(sample('low-res.jpg'))), 'QUALITY_TOO_LOW');
});

// --- 2. Every combination of the two AI results ----------------------------------

const ok = <T>(value: T): PromiseSettledResult<T> => ({ status: 'fulfilled', value });
const failed = <T>(reason: unknown): PromiseSettledResult<T> => ({ status: 'rejected', reason });

const scores = { sexual: 0, violence: 0.9 };
const safetyCases: Record<string, PromiseSettledResult<ModerationResult>> = {
  allowed: ok({ allowed: true, violations: [], scores }),
  blocked: ok({ allowed: false, violations: [{ category: 'violence', score: 0.9, threshold: 0.4 }], scores }),
  'error 400': failed(serviceError('bad image', { status: 400 })),
  'error 429': failed(serviceError('rate limited', { status: 429 })),
};

const aiCases: Record<string, PromiseSettledResult<AiVerdict>> = {
  acceptable: ok({ acceptable: true, problems: [], reason: 'fine' }),
  rejected: ok({ acceptable: false, problems: ['pixelated'], reason: 'blocky' }),
  'content filter': failed(serviceError('filtered', { status: 400, code: 'content_filter' })),
  'input refused': failed(serviceError('Your input image may contain content that is not allowed by our content safety system.', { status: 400, code: 'content_policy_violation' })),
  'error 400': failed(serviceError('bad image', { status: 400 })),
  'error 500': failed(serviceError('outage', { status: 500 })),
};

/**
 * Expected outcome for each combination.
 * Rule 1: the moderation result decides first, whatever the quality model said.
 * Rule 2: only when moderation allowed the image does the quality result count.
 * Rule 3: no combination with an error ever ends in PASS (fail closed).
 */
const expected: Record<string, Record<string, string>> = {
  allowed: {
    acceptable: 'PASS',
    rejected: 'QUALITY_TOO_LOW',
    'content filter': 'CONTENT_BLOCKED',
    'input refused': 'CONTENT_BLOCKED',
    'error 400': 'IMAGE_UNREADABLE',
    'error 500': 'QUALITY_CHECK_UNAVAILABLE',
  },
  blocked: Object.fromEntries(Object.keys(aiCases).map((k) => [k, 'CONTENT_BLOCKED'])),
  'error 400': Object.fromEntries(Object.keys(aiCases).map((k) => [k, 'IMAGE_UNREADABLE'])),
  'error 429': Object.fromEntries(Object.keys(aiCases).map((k) => [k, 'MODERATION_UNAVAILABLE'])),
};

const quality = { width: 800, height: 600, sharpness: 500 };

for (const [safetyName, safety] of Object.entries(safetyCases)) {
  for (const [aiName, ai] of Object.entries(aiCases)) {
    const want = expected[safetyName][aiName];
    test(`moderation ${safetyName} + quality model ${aiName} -> ${want}`, async () => {
      const got = await outcome(() => checkAiQuality(ai, checkSafety(safety), quality));
      assert.strictEqual(got, want);
    });
  }
}
