// While Computer use is on, a way into the account asks every time, even where Control Patch is Allow
// (spec/10 § Device check).

import { afterAll, beforeAll, expect, it } from 'vitest';
import { accessAll } from '../helpers/access-body.js';
import { until } from './harness.js';
import { startWhole, type Whole } from './whole-host.js';

let w: Whole;
beforeAll(async () => {
  w = await startWhole();
  // Widening needs the check once it is required, so the setting is made first.
  await w.app.settings(accessAll('always'));
  await w.app.settings({ experimentalComputerUse: true });
  await until(
    async () => (await w.app.rest('GET', '/api/check/state')).body['required'] === true,
    5000,
    'the check is required',
  );
}, 60_000);
afterAll(() => w.close());

it('asks about making a way in, though everything else an agent asks runs unasked', async () => {
  const agent = await w.app.chat('Agent');
  const shown = w.app.cards().length;
  const list = await w.server(agent, 'GET', '/api/jobs').answer;
  expect(list.status).toBe(200);
  expect(w.app.cards()).toHaveLength(shown);

  const mint = w.server(agent, 'POST', '/api/auth/pair/start', {}).answer;
  const card = await w.app.card();
  expect(card.request.access).toMatchObject({ group: 'accounts' });
  w.app.answer(card, 'deny');
  expect((await mint).body['error']).toBe('approval_denied');
});
