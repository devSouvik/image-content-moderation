/**
 * Unit tests for reading the AI quality model's answer (src/aiQuality/verdict.ts).
 * Run with `npm test`. No network or keys needed (the model is not called).
 */

import test from 'node:test';
import assert from 'node:assert';
import { parseQualityVerdict, parseContentVerdict, isContentFilterError } from '../src/aiQuality/verdict';

// --- Quality answer ---------------------------------------------------------------

test('reads an "acceptable" answer', () => {
  const v = parseQualityVerdict('{"edge_observation":"smooth","acceptable":true,"problems":[],"reason":"Sharp, clean photo."}');
  assert.deepStrictEqual(v, { acceptable: true, problems: [], reason: 'Sharp, clean photo.' });
});

test('reads a rejection with problems', () => {
  const v = parseQualityVerdict('{"acceptable":false,"problems":["pixelated","upscaled"],"reason":"Blocky edges."}');
  assert.strictEqual(v.acceptable, false);
  assert.deepStrictEqual(v.problems, ['pixelated', 'upscaled']);
});

test('drops problem names that are not on the fixed list', () => {
  const v = parseQualityVerdict('{"acceptable":false,"problems":["blurry","ugly"],"reason":"x"}');
  assert.deepStrictEqual(v.problems, ['blurry']);
});

test('throws on a non-JSON answer (caller then fails closed)', () => {
  assert.throws(() => parseQualityVerdict('looks fine to me'), /invalid JSON/);
});

test('throws on a missing answer', () => {
  assert.throws(() => parseQualityVerdict(undefined));
});

test('throws on JSON with the wrong shape', () => {
  assert.throws(() => parseQualityVerdict('{"ok":true}'), /unexpected answer/);
});

// --- Content answer ---------------------------------------------------------------

test('reads content flags, reason and visible text', () => {
  const v = parseContentVerdict(JSON.stringify({
    visible_text: 'F*** OFF', content_observation: 'rifle on table; swear word on sign',
    content_flags: ['weapons', 'vulgar_text'], content_reason: 'A rifle and a swear word.',
  }));
  assert.deepStrictEqual(v, { contentFlags: ['weapons', 'vulgar_text'], contentReason: 'A rifle and a swear word.', visibleText: 'F*** OFF' });
});

test('reads a clean content answer', () => {
  const v = parseContentVerdict('{"visible_text":"","content_observation":"none","content_flags":[],"content_reason":""}');
  assert.deepStrictEqual(v, { contentFlags: [], contentReason: '', visibleText: '' });
});

test('drops content flags that are not on the fixed list', () => {
  const v = parseContentVerdict('{"content_flags":["alcohol","kittens"]}');
  assert.deepStrictEqual(v.contentFlags, ['alcohol']);
});

test('content answer without flags throws (fails closed)', () => {
  assert.throws(() => parseContentVerdict('{"visible_text":"hi"}'), /unexpected answer/);
  assert.throws(() => parseContentVerdict('not json'), /invalid JSON/);
});

test('recognises an Azure content filter error', () => {
  assert.strictEqual(isContentFilterError({ status: 400, code: 'content_filter' }), true);
  // The code Azure's v1 API actually returned for a refused input image (2026-11-30).
  assert.strictEqual(isContentFilterError({ status: 400, code: 'content_policy_violation' }), true);
  assert.strictEqual(isContentFilterError({ status: 400, code: 'invalid_image' }), false);
});
