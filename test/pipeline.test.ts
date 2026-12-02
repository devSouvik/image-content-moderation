/**
 * Unit tests for the screening pipeline's states (src/pipeline/screenImage.ts).
 * Run with `npm test`. No network or keys needed.
 *
 * 1. The early, local steps (size, type, local quality): each failure ends
 *    in the right error code before any AI service is called.
 * 2. Every combination of the two parallel AI results (moderation x quality
 *    model): 4 x 8 = 32 cases, each checked against the expected outcome.
 * 3. The vision model's content flags and the BLOCKED_CONTENT setting.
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

const clean = { contentFlags: [], contentReason: '', visibleText: '' };
const aiCases: Record<string, PromiseSettledResult<AiVerdict>> = {
  acceptable: ok({ acceptable: true, problems: [], reason: 'fine', ...clean }),
  rejected: ok({ acceptable: false, problems: ['pixelated'], reason: 'blocky', ...clean }),
  'content flagged': ok({ acceptable: true, problems: [], reason: 'fine', contentFlags: ['weapons'], contentReason: 'a rifle', visibleText: '' }),
  'flagged + low quality': ok({ acceptable: false, problems: ['blurry'], reason: 'soft', contentFlags: ['hate_symbols'], contentReason: 'a Nazi flag', visibleText: '' }),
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
    'content flagged': 'CONTENT_BLOCKED',
    'flagged + low quality': 'CONTENT_BLOCKED', // content is checked before quality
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

test('content flag not in BLOCKED_CONTENT -> PASS (reported, not blocked)', async () => {
  const alcohol = ok<AiVerdict>({ acceptable: true, problems: [], reason: 'fine', contentFlags: ['alcohol'], contentReason: 'beer', visibleText: '' });
  assert.strictEqual(await outcome(() => checkAiQuality(alcohol, checkSafety(safetyCases.allowed), quality, ['weapons', 'drugs'])), 'PASS');
  assert.strictEqual(await outcome(() => checkAiQuality(alcohol, checkSafety(safetyCases.allowed), quality, ['alcohol'])), 'CONTENT_BLOCKED');
});

test('content block lists each category with detectedBy "vision-model"', () => {
  const both = ok<AiVerdict>({ acceptable: true, problems: [], reason: 'fine', contentFlags: ['drugs', 'vulgar_text'], contentReason: 'x', visibleText: 'abuse' });
  try {
    checkAiQuality(both, checkSafety(safetyCases.allowed), quality, ['drugs', 'vulgar_text']);
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err instanceof AppError);
    assert.deepStrictEqual((err.details as { violations: unknown }).violations, [
      { category: 'drugs', detectedBy: 'vision-model' },
      { category: 'vulgar_text', detectedBy: 'vision-model' },
    ]);
  }
});

for (const [safetyName, safety] of Object.entries(safetyCases)) {
  for (const [aiName, ai] of Object.entries(aiCases)) {
    const want = expected[safetyName][aiName];
    test(`moderation ${safetyName} + quality model ${aiName} -> ${want}`, async () => {
      const got = await outcome(() => checkAiQuality(ai, checkSafety(safety), quality));
      assert.strictEqual(got, want);
    });
  }
}
