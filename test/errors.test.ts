/**
 * Unit tests for the global error handler (src/errors/).
 * Run with `npm test`. No network or keys needed.
 */

import test from 'node:test';
import assert from 'node:assert';
import type { HttpRequest, InvocationContext } from '@azure/functions';
import { AppError, toErrorResponse, withErrorHandling, type ErrorBody } from '../src/errors';

/** A stand-in for the Azure Functions context that records what was logged. */
function fakeContext () {
  const logs: { level: string; args: unknown[] }[] = [];
  const context = {
    invocationId: 'req-123',
    log: (...args: unknown[]) => logs.push({ level: 'log', args }),
    warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
    error: (...args: unknown[]) => logs.push({ level: 'error', args }),
  } as unknown as InvocationContext;
  return { context, logs };
}

const request = {} as HttpRequest;
const body = (r: { jsonBody?: unknown }) => (r.jsonBody as ErrorBody).error;

test('an AppError becomes the standard error body with its status', () => {
  const r = toErrorResponse(new AppError('QUALITY_TOO_LOW', { problems: ['blurry'] }), 'req-1');
  assert.strictEqual(r.status, 422);
  assert.deepStrictEqual(r.jsonBody, {
    error: { code: 'QUALITY_TOO_LOW', message: 'Image quality too low.', details: { problems: ['blurry'] }, requestId: 'req-1' },
  });
});

test('details are left out when there are none', () => {
  const r = toErrorResponse(new AppError('EMPTY_BODY'));
  assert.deepStrictEqual(Object.keys(body(r)), ['code', 'message']);
});

test('an unexpected error becomes a generic 500 and does not leak its message', () => {
  const r = toErrorResponse(new Error('connection string AccountKey=secret is invalid'));
  assert.strictEqual(r.status, 500);
  assert.strictEqual(body(r).code, 'INTERNAL_ERROR');
  assert.doesNotMatch(JSON.stringify(r.jsonBody), /secret/);
});

test('withErrorHandling returns the handler response when nothing is thrown', async () => {
  const { context } = fakeContext();
  const r = await withErrorHandling(async () => ({ status: 201 }))(request, context);
  assert.strictEqual(r.status, 201);
});

test('withErrorHandling turns a thrown AppError into a 4xx response and logs a warning', async () => {
  const { context, logs } = fakeContext();
  const r = await withErrorHandling(async () => { throw new AppError('UNSUPPORTED_MEDIA_TYPE'); })(request, context);
  assert.strictEqual(r.status, 415);
  assert.strictEqual(body(r).requestId, 'req-123');
  assert.deepStrictEqual(logs.map((l) => l.level), ['warn']);
});

test('withErrorHandling logs the hidden cause of a 4xx error too, without returning it', async () => {
  const { context, logs } = fakeContext();
  const cause = new Error('Input buffer has corrupt header');
  const r = await withErrorHandling(async () => { throw new AppError('IMAGE_UNREADABLE', undefined, { cause }); })(request, context);
  assert.strictEqual(r.status, 422);
  assert.doesNotMatch(JSON.stringify(r.jsonBody), /corrupt header/);
  assert.strictEqual(logs[0].level, 'warn');
  assert.strictEqual(logs[0].args[1], cause);
});

test('withErrorHandling logs the hidden cause of a 5xx error', async () => {
  const { context, logs } = fakeContext();
  const cause = new Error('OpenAI 429 rate limit');
  const r = await withErrorHandling(async () => { throw new AppError('MODERATION_UNAVAILABLE', undefined, { cause }); })(request, context);
  assert.strictEqual(r.status, 502);
  assert.doesNotMatch(JSON.stringify(r.jsonBody), /429/);
  assert.strictEqual(logs[0].level, 'error');
  assert.strictEqual(logs[0].args[1], cause);
});

test('withErrorHandling turns a crash into 500 INTERNAL_ERROR', async () => {
  const { context } = fakeContext();
  const r = await withErrorHandling(async () => { throw new TypeError('x is undefined'); })(request, context);
  assert.strictEqual(r.status, 500);
  assert.strictEqual(body(r).code, 'INTERNAL_ERROR');
});
