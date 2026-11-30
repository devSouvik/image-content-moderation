/**
 * Unit tests: run with `npm test`.
 *
 * These test the moderation policy (given a set of scores, is the image
 * allowed or blocked? evaluate in src/moderation/policy.ts) and the client's
 * handling of OpenAI's answer (src/moderation/client.ts), with fetch stubbed.
 *
 * They never call OpenAI, so they are free, fast, and need no keys or
 * network. To score real images against OpenAI, use `npm run score`.
 */

import test from 'node:test';
import assert from 'node:assert';
import { analyzeImage, evaluate, unscoredImageCategories } from '../src/moderation';

// --- Moderation policy (scores 0-1) --------------------------------------------

// Same defaults as the app. `safeScores` looks like a typical harmless photo.
// The last argument to evaluate() is "also block when OpenAI flags it".
const limits: Record<string, number> = { sexual: 0.3, violence: 0.4, 'violence/graphic': 0.3, 'self-harm': 0.3 };
const safeScores: Record<string, number> = { sexual: 0.001, violence: 0.02, 'violence/graphic': 0.001, 'self-harm': 0 };

test('allows a safe image', () => {
  const r = evaluate({ flagged: false, categories: {}, scores: safeScores }, limits, true);
  assert.deepStrictEqual(r, { allowed: true, violations: [] });
});

test('blocks when a score reaches its threshold', () => {
  const r = evaluate({ flagged: false, categories: {}, scores: { ...safeScores, violence: 0.4 } }, limits, true);
  assert.strictEqual(r.allowed, false);
  assert.deepStrictEqual(r.violations, [{ category: 'violence', score: 0.4, threshold: 0.4 }]);
});

test('blocks when OpenAI flags it, even under our thresholds', () => {
  const analysis = { flagged: true, categories: { sexual: true }, scores: { ...safeScores, sexual: 0.2 } };
  const r = evaluate(analysis, limits, true);
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.violations[0].threshold, 'openai-flagged');
});

test('ignores the OpenAI flag when blockOnFlagged is off', () => {
  const analysis = { flagged: true, categories: { sexual: true }, scores: { ...safeScores, sexual: 0.2 } };
  assert.strictEqual(evaluate(analysis, limits, false).allowed, true);
});

// --- Moderation client (fetch is stubbed: no network, no key) ------------------

const IMAGE_CATEGORIES = ['sexual', 'violence', 'violence/graphic', 'self-harm', 'self-harm/intent', 'self-harm/instructions'];
const allImage = Object.fromEntries(IMAGE_CATEGORIES.map((c) => [c, ['image']]));
const png = Buffer.from('fake');

/** Replace global fetch with one canned response for the duration of `fn`; returns the request body sent. */
async function withFetch(status: number, body: unknown, fn: () => Promise<void>): Promise<Record<string, unknown>> {
  const original = globalThis.fetch;
  let sent: Record<string, unknown> = {};
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Response(JSON.stringify(body), { status, headers: { 'x-request-id': 'req_abc123' } });
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return sent;
}

test('client sends the pinned model snapshot, not -latest', async () => {
  const sent = await withFetch(200, { results: [{ flagged: false, category_scores: {}, category_applied_input_types: allImage }] }, async () => {
    await analyzeImage(png, 'image/png', { apiKey: 'k' });
  });
  assert.strictEqual(sent.model, 'omni-moderation-2024-09-26');
});

test('client returns OpenAI x-request-id with the result', async () => {
  await withFetch(200, { results: [{ flagged: false, category_scores: { violence: 0.12345 }, category_applied_input_types: allImage }] }, async () => {
    const a = await analyzeImage(png, 'image/png', { apiKey: 'k' });
    assert.strictEqual(a.requestId, 'req_abc123');
    assert.strictEqual(a.scores.violence, 0.1235);
  });
});

test('client error carries status, code and x-request-id', async () => {
  await withFetch(429, { error: { message: 'Rate limit', code: 'rate_limit_exceeded' } }, async () => {
    await assert.rejects(analyzeImage(png, 'image/png', { apiKey: 'k' }), (err: Error & { status?: number; code?: string; requestId?: string }) => {
      assert.strictEqual(err.status, 429);
      assert.strictEqual(err.code, 'rate_limit_exceeded');
      assert.strictEqual(err.requestId, 'req_abc123');
      assert.match(err.message, /x-request-id: req_abc123/);
      return true;
    });
  });
});

test('client fails closed (502) when an image category was not scored on the image', async () => {
  const partial = { ...allImage, 'violence/graphic': ['text'] };
  await withFetch(200, { results: [{ flagged: false, category_scores: {}, category_applied_input_types: partial }] }, async () => {
    await assert.rejects(analyzeImage(png, 'image/png', { apiKey: 'k' }), (err: Error & { status?: number }) => {
      assert.strictEqual(err.status, 502);
      assert.match(err.message, /violence\/graphic/);
      return true;
    });
  });
});

test('unscoredImageCategories: all scored -> empty; field missing -> every image category', () => {
  assert.deepStrictEqual(unscoredImageCategories({ category_applied_input_types: allImage }), []);
  assert.deepStrictEqual(unscoredImageCategories({}), IMAGE_CATEGORIES);
});
