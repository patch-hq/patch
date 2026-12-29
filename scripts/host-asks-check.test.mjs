import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offenders, waitsByHand, waitsOnServerByHand } from './host-asks-check.mjs';

test('looking a waiting entry up by the requestId of a frame heard is a hand-written ask', () => {
  assert.equal(waitsByHand('const w = waiting.get(frame.requestId);'), true);
  assert.equal(waitsByHand('this.pending.delete( msg.requestId )'), true);
});

test('a lookup by anything else is not', () => {
  assert.equal(waitsByHand('const w = waiting.get(req.params.requestId);'), false);
  assert.equal(waitsByHand('const route = routes.get(frame.type);'), false);
  assert.equal(waitsByHand('hostLink.onEvent(() => {});'), false);
});

test('on the host, a promise parked by request id behind a timer is a hand-written ask', () => {
  const map =
    'new Promise((r) => { waiters.set(id, r); setTimeout(f, 1) }); waiters.get(event.requestId);';
  assert.equal(waitsOnServerByHand(map), true);
  const list =
    'new Promise(() => deadline(1, f)); waiting.findIndex((w) => w.requestId === event.requestId);';
  assert.equal(waitsOnServerByHand(list), true);
});

test('on the host, looking a request up by id for another reason is not', () => {
  assert.equal(waitsOnServerByHand('sessions.get(event.requestId);'), false);
  assert.equal(
    waitsOnServerByHand('new Promise(r => setTimeout(r, 1)); x.get(frame.type);'),
    false,
  );
});

test('no file in the server or the host waits by hand', () => {
  assert.deepEqual(offenders(), []);
});
