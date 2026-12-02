/**
 * Unit tests for list settings (src/config.ts), used by BLOCKED_CONTENT.
 * Run with `npm test`.
 */

import test from 'node:test';
import assert from 'node:assert';
import { list } from '../src/config';

const ALLOWED = ['weapons', 'drugs', 'alcohol'] as const;
const NAME = 'TEST_LIST_SETTING';

function withSetting(value: string | undefined, fn: () => void): void {
  if (value === undefined) delete process.env[NAME];
  else process.env[NAME] = value;
  try {
    fn();
  } finally {
    delete process.env[NAME];
  }
}

test('not set or empty -> every allowed item', () => {
  withSetting(undefined, () => assert.deepStrictEqual(list(NAME, ALLOWED), ['weapons', 'drugs', 'alcohol']));
  withSetting('', () => assert.deepStrictEqual(list(NAME, ALLOWED), ['weapons', 'drugs', 'alcohol']));
});

test('"none" -> empty list', () => {
  withSetting('None', () => assert.deepStrictEqual(list(NAME, ALLOWED), []));
});

test('ignores case, spaces and duplicates', () => {
  withSetting(' Weapons , DRUGS,weapons ', () => assert.deepStrictEqual(list(NAME, ALLOWED), ['weapons', 'drugs']));
});

test('unknown item stops the app with a clear error', () => {
  withSetting('weapons,kittens', () => assert.throws(() => list(NAME, ALLOWED), /TEST_LIST_SETTING.*kittens/));
});
