import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundedStop } from './bounded';

function captureErrors(): { calls: unknown[][]; restore: () => void } {
  const original = console.error;
  const calls: unknown[][] = [];
  console.error = (...args: unknown[]) => void calls.push(args);
  return { calls, restore: () => (console.error = original) };
}

test('boundedStop: a stop that finishes logs nothing', async () => {
  const log = captureErrors();
  try {
    await boundedStop('the server', async () => undefined, 50);
    assert.equal(log.calls.length, 0);
  } finally {
    log.restore();
  }
});

test('boundedStop: gives up on a stop that never answers, and says so', async () => {
  const log = captureErrors();
  try {
    await boundedStop('the server', () => new Promise(() => undefined), 20);
    assert.equal(log.calls.length, 1);
    assert.match(String(log.calls[0]?.[0]), /the server did not stop within 20ms/);
  } finally {
    log.restore();
  }
});

test('boundedStop: a stop that fails is logged and the quit carries on', async () => {
  const log = captureErrors();
  try {
    await boundedStop('the host', () => Promise.reject(new Error('boom')), 50);
    assert.equal(log.calls.length, 1);
  } finally {
    log.restore();
  }
});
