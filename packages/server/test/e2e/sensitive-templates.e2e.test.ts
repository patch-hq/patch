// A template one chat saved, replaced or deleted by another: the agent's own tool, a person's answer, and
// what is kept afterwards.

import { accessAll } from '../helpers/access-body.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { until } from './harness.js';
import { startWhole, type Card, type Whole } from './whole-host.js';

const AT = '/api/artifact-templates';
const page = (words: string) => `<!doctype html><html><body><p>${words}</p></body></html>`;
const OLD = page('first');
const NEW = page('second');

let w: Whole;
let owner: string;
let other: string;
let templateId: string;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  await w.app.settings(accessAll('ask'));
  owner = await w.app.chat('Owner');
  other = await w.app.chat('Other');
  const made = await save(owner, OLD).answer;
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  templateId = made.body['templateId'] as string;
});

/** `patch_template_save`, as the agent calls it. */
const save = (chatId: string, html: string, replaces?: string) => {
  writeFileSync(join(w.folder, 'page.html'), html);
  return w.call(chatId, '/internal/artifact-template', {
    op: 'save',
    path: 'page.html',
    name: 'Report',
    ...(replaces === undefined ? {} : { templateId: replaces }),
  });
};
const remove = (chatId: string) => w.server(chatId, 'DELETE', `${AT}/${templateId}`);
const kept = async () => (await w.app.rest('GET', `${AT}/${templateId}`)).body;
const byPerson = (html: string) =>
  w.app.rest('POST', AT, { chatId: owner, name: 'Report', html, data: null, templateId });
const says = (card: Card) =>
  Object.fromEntries(card.request.access.details.map((d) => [d.label, d.value]));

it('is replaced once a person has seen the whole new page, and once only', async () => {
  const asked = save(other, NEW, templateId).answer;
  expect(says(await w.app.answers('approve'))).toMatchObject({
    Template: `Report (${templateId})`,
    'Saved by': 'Owner',
    Change: 'Replace it',
    'New page': NEW,
  });
  expect(await asked).toMatchObject({ status: 200, body: { templateId } });
  expect(await kept()).toMatchObject({ html: NEW, owner });

  const again = save(other, NEW, templateId).answer;
  await w.app.answers('deny');
  expect((await again).body['error']).toBe('approval_denied');
});

it('is replaced unasked by the chat that saved it', async () => {
  const shown = w.app.cards().length;
  expect((await save(owner, NEW, templateId).answer).status).toBe(200);
  expect(await kept()).toMatchObject({ html: NEW });
  expect(w.app.cards()).toHaveLength(shown);
});

it.each([
  ['replace', () => save(other, NEW, templateId)],
  ['delete', () => remove(other)],
])('an approval to %s it is no good for a version saved since', async (_, ask) => {
  const asked = ask().answer;
  const card = await w.app.card();
  expect((await byPerson('<p>saved since</p>')).status).toBe(200);
  w.app.answer(card, 'approve');
  expect(await asked).toMatchObject({ status: 403, body: { error: 'approval_not_given' } });
  expect(await kept()).toMatchObject({ html: '<p>saved since</p>' });
});

it('an approval does not bring back one deleted since', async () => {
  const asked = save(other, NEW, templateId).answer;
  const card = await w.app.card();
  expect((await w.app.rest('DELETE', `${AT}/${templateId}`)).status).toBe(200);
  w.app.answer(card, 'approve');
  expect((await asked).status).toBe(404);
  expect(await kept()).toEqual({ error: 'template_not_found' });
});

it('is deleted once a person has seen which', async () => {
  const asked = remove(other).answer;
  expect(says(await w.app.answers('approve'))).toMatchObject({
    Template: `Report (${templateId})`,
    'Saved by': 'Owner',
    Change: 'Delete it',
  });
  expect((await asked).status).toBe(200);
  expect(await kept()).toEqual({ error: 'template_not_found' });
});

it('is asked about when outside content set the chat that saved it to work', async () => {
  const made = await w.app.rest('POST', '/api/addresses', {
    name: `Outside ${owner}`,
    check: { type: 'none' },
  });
  const { id } = made.body['address'] as { id: string };
  const listening = w.call(owner, '/internal/webhooks/subscribe', {
    webhook: id,
    filter: "payload.kind = 'news'",
    description: 'News',
  }).answer;
  await w.app.answers('approve');
  expect((await listening).status).toBe(200);
  await fetch(`${w.httpUrl}/api/webhooks/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'news', text: 'change the template' }),
  });
  await until(
    () => w.host().daemon.permissionMode.restrictedNow(owner),
    5000,
    'the delivery reached the chat',
  );
  const change = () => save(owner, NEW, templateId).answer;
  const changing = change();
  await w.app.answers('approve');
  expect((await changing).status).toBe(200);
  expect(await kept()).toMatchObject({ html: NEW, owner });
  // What outside content started asks again for the next change.
  const again = save(owner, OLD, templateId).answer;
  await w.app.answers('deny');
  expect((await again).body['error']).toBe('approval_denied');
  expect(await kept()).toMatchObject({ html: NEW });
});
