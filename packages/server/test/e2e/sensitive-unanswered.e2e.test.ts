// A card nobody answers in time: it runs out, the agent goes away first, or the host restarts under it.

import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { PROMPT_CATALOGUE, type WireEvent } from '@patch/wire';
import type * as Policy from '../../../host/src/chat/permissionPolicy.js';
import { record, until } from './harness.js';
import { HOST, startWhole, type Whole } from './whole-host.js';

const HOUR = 3_600_000;
/** How long a card lives, in place of its hour. */
const life = vi.hoisted(() => ({ ms: 3_600_000 }));
vi.mock('../../../host/src/chat/permissionPolicy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Policy>();
  return {
    ...actual,
    answerWindow: (...args: Parameters<typeof Policy.answerWindow>) => {
      const window = actual.answerWindow(...args);
      return window && { ...window, timeoutMs: life.ms };
    },
  };
});

let w: Whole;
let agent: string;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  life.ms = HOUR;
  agent = await w.app.chat('Agent');
});

const rename = (hostName: string) =>
  w.server(agent, 'POST', '/api/hosts/rename', { hostId: HOST, hostName });
const nameNow = () => w.registry.hostName(HOST);
/** How every open app is told the card ended. */
const endOf = async (requestId: string) => {
  const found = () =>
    w.app.seen.find((e) => e.type === 'chat.permission_response' && e.requestId === requestId);
  await until(() => found() !== undefined, 5000, 'the card is ended');
  return found();
};

it('runs nothing once the card has run out, says how to carry on, and takes no answer after', async () => {
  life.ms = 200;
  const asked = rename('Too late');
  const card = await w.app.card();
  expect(await asked.answer).toMatchObject({
    status: 403,
    body: {
      error: 'approval_expired',
      message: PROMPT_CATALOGUE.get('denial.approval-expired').default,
    },
  });

  expect(await endOf(card.requestId)).toMatchObject({
    approve: false,
    by: 'expiry',
  });

  life.ms = HOUR;
  w.app.answer(card, 'approve');
  const again = rename('Too late');
  expect((await w.app.answers('deny')).requestId).not.toBe(card.requestId);
  expect((await again.answer).status).toBe(403);
  expect(nameNow()).not.toBe('Too late');
});

it('runs nothing for an agent that has gone, tells the chat, and lets it repeat the request once', async () => {
  const asked = rename('Approved late');
  const card = await w.app.card();
  await asked.leave();
  w.app.answer(card, 'approve');
  await until(
    () =>
      w.app.seen.some(
        (e) =>
          e.type === 'chat.message' &&
          e.chatId === agent &&
          JSON.stringify(e).includes(card.request.sensitive.title),
      ),
    5000,
    'the chat is told',
  );
  expect(nameNow()).not.toBe('Approved late');

  const shown = w.app.cards().length;
  expect((await rename('Approved late').answer).status).toBe(200);
  expect(nameNow()).toBe('Approved late');
  expect(w.app.cards()).toHaveLength(shown);

  const third = rename('Approved late');
  await w.app.answers('deny');
  expect((await third.answer).status).toBe(403);
});

it('a page of the chat says which cards are open, and leaves out one a restart ended', async () => {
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
  const { requestId } = await w.app.card();
  await says([requestId]);
  await w.restartHost();
  await asked;
  await says([]);
}, 30_000);

it('a restart takes the open card with it, and a yes to that one is worth nothing after', async () => {
  const asked = rename('Around a restart').answer.catch(() => undefined);
  const card = await w.app.card();
  await w.restartHost();
  await asked;
  w.app.answer(card, 'approve');

  const again = rename('Around a restart');
  const next = await w.app.card();
  expect(next.requestId).not.toBe(card.requestId);
  expect(nameNow()).not.toBe('Around a restart');
  w.app.answer(next, 'approve');
  expect((await again.answer).status).toBe(200);
  expect(nameNow()).toBe('Around a restart');
});
