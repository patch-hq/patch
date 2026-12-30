import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offenders, staleExemptions, waitsByHand } from './host-asks-check.mjs';

const caught = (name, body) =>
  test(`a hand-written waiter is found: ${name}`, () => assert.equal(waitsByHand(body), true));

// The server's styles.
caught(
  'map lookup by the heard frame',
  `const w = new Map(); const p = new Promise((r) => w.set(id, r));
   link.onEvent((e) => { w.get(e.requestId)?.(e); });`,
);
caught(
  'destructured id',
  `const m = new Map(); new Promise((r) => m.set(id, r));
   link.onEvent((e) => { const { requestId } = e; m.get(requestId)?.(e); });`,
);
caught(
  'destructured and renamed',
  `new Promise((r) => m.set(id, r));
   on(({ requestId: rid }) => m.delete(rid));`,
);
caught(
  'id copied into a name first',
  `new Promise((r) => m.set(id, r)); on((e) => { const rid = e.requestId; m.get(rid); });`,
);
caught(
  'index lookup',
  `const waiters = {}; new Promise((r) => { waiters[id] = r; });
   on((e) => waiters[e.requestId]?.(e));`,
);
caught(
  'one-shot listener comparing the id',
  `new Promise((resolve) => { const off = link.onEvent((e) => { if (e.requestId === id) { off(); resolve(e); } }); });`,
);
caught(
  'bracket access to the property',
  `new Promise((r) => w.set(id, r)); on((e) => w.get(e['requestId']));`,
);
caught(
  'a key built from the id',
  `new Promise((r) => takes.set(k, r)); on((e) => takes.get(\`\${hostId} \${e.requestId}\`));`,
);
caught(
  'a key built by concatenation',
  `new Promise((r) => takes.set(k, r)); on((e) => takes.get(hostId + ' ' + e.requestId));`,
);
caught(
  'a cast around the id',
  `new Promise((r) => w.set(id, r)); on((e) => w.get((e as { requestId: string }).requestId));`,
);
// The host's styles.
caught(
  'Promise.withResolvers with a map and a deadline',
  `const m = new Map(); const d = Promise.withResolvers(); m.set(id, d); deadline(5, () => m.delete(id));
   link.on((e) => m.get(e.requestId)?.resolve(e));`,
);
caught(
  'a one-shot listener with no lookup call',
  `await new Promise((res) => { const h = (e) => { if (e.requestId !== id) return; link.off(h); res(e); }; link.on(h); });`,
);
caught(
  'compared the other way round',
  `new Promise((res) => on((e) => { if (id === e.requestId) res(e); }));`,
);

const passes = (name, body) =>
  test(`not an ask: ${name}`, () => assert.equal(waitsByHand(body), false));

passes('a lookup by anything else', `new Promise((r) => w.set(id, r)); w.get(req.params.id);`);
passes('a lookup by frame type', `new Promise((r) => w.set(id, r)); w.get(frame.type);`);
passes(
  'a request id checked against a literal or undefined',
  `new Promise((r) => r(1)); if (e.requestId === undefined) return; if (e.requestId !== 'x') return;`,
);
passes(
  'the id read to forward a frame, with nothing waiting on a promise',
  `const replyWaits = new Map(); on((e) => { const w = replyWaits.get(e.requestId); if (w) send(w.to, e); });`,
);
passes(
  'a promise that has nothing to do with the id',
  `const sleep = new Promise((r) => setTimeout(r, 5)); sessions.get(event.sessionId);`,
);
passes(
  'the id only written into a frame',
  `new Promise((r) => r(1)); send({ type: 'x', requestId });`,
);

test('an exempt file is not found, and every exemption still describes a waiter', () => {
  assert.deepEqual(offenders(), []);
  assert.deepEqual(staleExemptions(), []);
});
