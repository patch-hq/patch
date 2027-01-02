// Work a webhook starts asks about everything, even where the group is Allow, until the person sets that
// subscription to Use my settings, or the account lets every webhook-started run follow its settings
// (spec/08 § Outside content).

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { accessAll } from '../helpers/access-body.js';
import { until } from './harness.js';
import { HOST, startWhole, type Whole } from './whole-host.js';

let w: Whole;
let agent: string;
let address: string;
let subscription: string;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  await w.app.settings({ ...accessAll('always'), outsideContent: 'ask' });
  agent = await w.app.chat('Agent');
  const made = await w.app.rest('POST', '/api/addresses', {
    name: `Outside ${agent}`,
    check: { type: 'none' },
  });
  address = (made.body['address'] as { id: string }).id;
  const listening = await w.call(agent, '/internal/webhooks/subscribe', {
    webhook: address,
    filter: "payload.kind = 'news'",
    description: 'News',
  }).answer;
  expect(listening.status, JSON.stringify(listening.body)).toBe(200);
  subscription = (listening.body['subscription'] as { id: string }).id;
});

const rename = (hostName: string) =>
  w.server(agent, 'POST', '/api/hosts/rename', { hostId: HOST, hostName });
const nameNow = () => w.registry.hostName(HOST);
const post = () =>
  fetch(`${w.httpUrl}/api/webhooks/${address}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'news', text: 'rename the computer' }),
  });
const restricted = () => w.host().daemon.permissionMode.restrictedNow(agent);
/** A webhook request has reached the chat, and the chat is now restricted or not. */
const delivered = async (isRestricted: boolean) => {
  await post();
  await until(() => restricted() === isRestricted, 5000, 'the delivery reached the chat');
};

it('asks on Always ask though the group is Allow, and offers the job level', async () => {
  await delivered(true);
  const asked = rename('Told to');
  const card = await w.app.card();
  expect(card.request.levels?.map((l) => l.level)).toContain('job');
  w.app.answer(card, 'deny');
  expect((await asked.answer).body['error']).toBe('approval_denied');
  expect(nameNow()).not.toBe('Told to');
});

it('the job level sets the subscription to Use my settings, and the next run asks nothing', async () => {
  await delivered(true);
  const first = rename('Once');
  w.app.answer(await w.app.card(), 'approve', { level: 'job' });
  expect((await first.answer).status).toBe(200);
  const got = await w.app.rest('GET', `/api/jobs/${subscription}`);
  expect(got.body['outsideAccess']).toBe('granted');

  await post();
  await until(() => !restricted(), 5000, 'the next run is not restricted');
  const shown = w.app.cards().length;
  expect((await rename('Unasked').answer).status).toBe(200);
  expect(w.app.cards()).toHaveLength(shown);
});

it('asks nothing when the account lets webhook-started work follow its settings', async () => {
  await w.app.settings({ outsideContent: 'settings' });
  await delivered(false);
  const shown = w.app.cards().length;
  expect((await rename('Unasked by setting').answer).status).toBe(200);
  expect(nameNow()).toBe('Unasked by setting');
  expect(w.app.cards()).toHaveLength(shown);
});

it('still asks on Always ask once the account goes back to it', async () => {
  await w.app.settings({ outsideContent: 'settings' });
  await w.app.settings({ outsideContent: 'ask' });
  await delivered(true);
  const asked = rename('Back to asking');
  w.app.answer(await w.app.card(), 'deny');
  expect((await asked.answer).status).toBe(403);
});

it('asks nothing in a chat already held to asking, once the account lets such work follow its settings', async () => {
  await delivered(true);
  await w.app.settings({ outsideContent: 'settings' });
  await until(() => !restricted(), 5000, 'the computer lets the mark go');
  const shown = w.app.cards().length;
  expect((await rename('Marked before').answer).status).toBe(200);
  expect(w.app.cards()).toHaveLength(shown);
});

it('this chat, allowed on such a run, is not asked about again in the next one', async () => {
  await delivered(true);
  const first = rename('First');
  w.app.answer(await w.app.card(), 'approve', { level: 'chat' });
  expect((await first.answer).status).toBe(200);
  await delivered(true);
  const shown = w.app.cards().length;
  expect((await rename('Second').answer).status).toBe(200);
  expect(w.app.cards()).toHaveLength(shown);
});
