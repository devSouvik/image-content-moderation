/**
 * Unit tests for image type detection (src/image/imageType.ts).
 * Run with `npm test`. No network or keys needed.
 */

import test from 'node:test';
import assert from 'node:assert';
import { detectImageType } from '../src/image/imageType';

test('detects supported image types from magic bytes', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(8)]);
  assert.strictEqual(detectImageType(png)?.type, 'image/png');
  assert.strictEqual(detectImageType(jpg)?.type, 'image/jpeg');
  assert.strictEqual(detectImageType(Buffer.from('not an image at all')), null);
});

test('AVIF renamed to .jpeg is rejected', () => {
  // "....ftypavif" - the header of the AVIF file that failed in Postman
  const avif = Buffer.from('0000002066747970617669660000000000', 'hex');
  assert.strictEqual(detectImageType(avif), null);
});

test('BMP is rejected (OpenAI does not accept it)', () => {
  const bmp = Buffer.concat([Buffer.from('BM'), Buffer.alloc(12)]);
  assert.strictEqual(detectImageType(bmp), null);
});
