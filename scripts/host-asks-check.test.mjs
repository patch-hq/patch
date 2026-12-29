import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitsByHand } from './host-asks-check.mjs';

test('a pending map, a timer and a host-link listener together are a hand-written ask', () => {
  const src =
    'const pending = new Map();\ndeps.hostLink.onEvent(() => {});\nsetTimeout(() => {}, 5);';
  assert.equal(waitsByHand(src), true);
  assert.equal(waitsByHand('deps.hostLink.onEvent(() => {});'), false);
  assert.equal(
    waitsByHand('const routes = new Map();\nhostLink.onEvent(() => {});\nsetTimeout(f, 1);'),
    false,
  );
});
