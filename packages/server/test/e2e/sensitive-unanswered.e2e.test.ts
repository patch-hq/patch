// A request nobody answers for a while, or whose agent has gone: it waits with no time limit, an answer always
// takes effect once, and the chat is told in a Permission line. A restart, of the host or the server, loses neither.

import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { accessAll } from '../helpers/access-body.js';
import { record, until } from './harness.js';
import { HOST, startWhole, type Whole } from './whole-host.js';

let w: Whole;
let agent: string;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  await w.app.settings(accessAll('ask'));
  agent = await w.app.chat('Agent');
});

const rename = (hostName: string) =>
  w.server(agent, 'POST', '/api/hosts/rename', { hostId: HOST, hostName });
const nameNow = () => w.registry.hostName(HOST);

/** What the chat was sent by Patch itself about `title`: one Permission line, never a message of the person's. */
const told = (title: string) =>
  w.app.seen.filter(
    (e) =>
      e.type === 'chat.message' &&
      e.chatId === agent &&
      (e as { line?: { type: string; title?: string } }).line?.type === 'permission' &&
      (e as { line?: { title?: string } }).line?.title === title,
  );

it('runs a yes for an agent that has gone once, and tells the chat', async () => {
  const asked = rename('Approved late');
  const card = await w.app.card();
  await asked.leave();
  w.app.answer(card, 'approve');
  await until(() => nameNow() === 'Approved late', 5000, 'the kept request runs');
  await until(() => told(card.request.access.title).length === 1, 5000, 'the chat is told');
  expect(told(card.request.access.title)[0]).toMatchObject({
    line: { outcome: 'allowed', ran: 'yes' },
  });

  // The same request again is a new one: it asks.
  const again = rename('Approved late');
  expect((await w.app.answers('deny')).requestId).not.toBe(card.requestId);
  expect((await again.answer).status).toBe(403);
});

it('tells the chat of a no when the agent has gone, and runs nothing', async () => {
  const asked = rename('Refused late');
  const card = await w.app.card();
  await asked.leave();
  w.app.answer(card, 'deny', { reason: 'wrong computer' });
  await until(() => told(card.request.access.title).length === 1, 5000, 'the chat is told');
  expect(told(card.request.access.title)[0]).toMatchObject({
    line: { outcome: 'denied', ran: 'no', reason: expect.stringContaining('wrong computer') },
  });
  expect(nameNow()).not.toBe('Refused late');
});

const closed = (requestId: string) =>
  w.app.seen.filter(
    (e) =>
      e.type === 'chat.permission_response' &&
      e.requestId === requestId &&
      (e as { withdrawn?: boolean }).withdrawn === true,
  );

it('an archived chat closes its waiting card for the apps, and a late yes runs nothing', async () => {
  const asked = rename('Archived while waiting').answer.catch(() => undefined);
  const card = await w.app.card();
  const { status } = await w.app.rest('POST', `/api/chats/${agent}/archive`, { archived: true });
  expect(status).toBe(200);
  await until(() => closed(card.requestId).length === 1, 5000, 'the card is closed');
  await asked;
  w.app.answer(card, 'approve');
  await new Promise((r) => setTimeout(r, 300));
  expect(nameNow()).not.toBe('Archived while waiting');
}, 30_000);

it('a page of the chat says which cards are open, one a restart put back included', async () => {
  type Page = Extract<WireEvent, { type: 'chat.history' }>;
  const pages = record(w.app.client, ['chat.history']) as Page[];
  const openNow = async (): Promise<string[] | undefined> => {
    const requestId = `page-${pages.length}`;
    w.app.client.send({ type: 'chat.history_request', requestId, chatId: agent });
    const mine = () => pages.find((p) => p.requestId === requestId);
    await until(() => mine() !== undefined, 5000, 'the page is answered');
    return mine()!.open;
  };
  const says = (ids: string[]) =>
    vi.waitFor(async () => expect(await openNow()).toEqual(ids), { timeout: 10_000 });

  const asked = rename('On a page').answer.catch(() => undefined);
  const card = await w.app.card();
  const { requestId } = card;
  await says([requestId]);
  await w.restartHost();
  await asked;
  await says([requestId]);
  w.app.answer(card, 'deny');
}, 30_000);

it('a host restart leaves the card as it was, and a yes runs the kept request once', async () => {
  const asked = rename('Around a restart').answer.catch(() => undefined);
  const card = await w.app.card();
  await w.restartHost();
  await asked;
  const shown = w.app.cards().length;

  expect(nameNow()).not.toBe('Around a restart');
  w.app.answer(card, 'approve');
  await until(() => nameNow() === 'Around a restart', 5000, 'the kept request runs');
  await until(() => told(card.request.access.title).length === 1, 5000, 'the chat is told');
  expect(w.app.cards()).toHaveLength(shown);
}, 30_000);

it.each(['approve', 'deny'] as const)(
  'tells the chat of a person’s %s when the restart ended the call that asked',
  async (decision) => {
    const asked = rename(`Told ${decision}`).answer.catch(() => undefined);
    const card = await w.app.card();
    await w.restartHost();
    await asked;
    w.app.answer(card, decision);
    await until(() => told(card.request.access.title).length === 1, 5000, 'the chat is told');
    await until(
      () => (nameNow() === `Told ${decision}`) === (decision === 'approve'),
      5000,
      'it ran only on a yes',
    );
  },
  30_000,
);

it('a server restart leaves the card open for an app that connects after it, and the same yes runs it', async () => {
  type Page = Extract<WireEvent, { type: 'chat.history' }>;
  const asked = rename('Around the server').answer;
  const card = await w.app.card();
  await w.restartServer();

  const phone = await w.signIn('web', 'web-2');
  const pages = record(phone.client, ['chat.history']) as Page[];
  phone.client.send({ type: 'chat.history_request', requestId: 'after', chatId: agent });
  await until(() => pages.length === 1, 5000, 'the page is answered');
  expect(pages[0]!.pending).toMatchObject([
    { type: 'chat.permission_request', requestId: card.requestId, request: card.request },
  ]);
  expect(nameNow()).not.toBe('Around the server');
  phone.answer(card, 'approve');
  expect((await asked).status).toBe(200);
  expect(nameNow()).toBe('Around the server');
  await phone.client.close();
}, 30_000);
