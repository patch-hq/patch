import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offenders, waitsByHand } from './host-asks-check.mjs';

test('looking a waiting entry up by the requestId of a frame heard is a hand-written ask', () => {
  assert.equal(waitsByHand('const w = waiting.get(frame.requestId);'), true);
  assert.equal(waitsByHand('this.pending.delete( msg.requestId )'), true);
});

test('a lookup by anything else is not', () => {
  assert.equal(waitsByHand('const w = waiting.get(req.params.requestId);'), false);
  assert.equal(waitsByHand('const route = routes.get(frame.type);'), false);
  assert.equal(waitsByHand('hostLink.onEvent(() => {});'), false);
});

test('no file in the server waits by hand', () => {
  assert.deepEqual(offenders(), []);
});
