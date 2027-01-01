// An app's hidden chat that waits for a message: the card for its subscription stays until the person answers, and
// its item stays active until what it waits for has come.

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AppItemView } from '@patch/wire';
import { until } from './harness.js';
import { HOST, startWhole, type Whole } from './whole-host.js';

let w: Whole;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());

it('asks the person without holding the chat up, and its item is active while it waits', async () => {
  const connected = await w.app.rest('POST', '/api/apps', { name: 'To do', startsChats: true });
  const { key } = connected.body as { key: string };
  const item = async (method: string, path: string, body?: object): Promise<AppItemView> => {
    const res = await fetch(`${w.httpUrl}/api/app/items/${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return (await res.json()) as AppItemView;
  };
  const reads = (state: string) =>
    until(async () => (await item('GET', 't1')).state === state, 10_000, `the item is ${state}`);
  const made = await w.app.rest('POST', '/api/addresses', { name: 'Phone', bearer: true });
  expect(made.status).toBeLessThan(300);

  const { chatId } = await item('POST', 't1/start', {
    title: 'Ask Sam',
    message: 'Ask Sam and wait for the reply',
    host: HOST,
    folder: w.folder,
    hidden: true,
  });
  w.app.client.send({ type: 'chat.focus_change', chatId });
  await reads('done');

  const subscribe = () =>
    w.call(chatId, '/internal/webhooks/subscribe', {
      webhook: 'Phone',
      filter: 'true',
      description: 'A reply from Sam',
    }).answer;
  const asked = await subscribe();
  expect(asked).toMatchObject({ status: 409, body: { error: 'approval_waiting' } });
  const card = await w.app.card();
  expect(card).toMatchObject({ chatId });
  expect(card.expiry).toBeUndefined();
  await reads('pending');

  w.app.answer(card, 'approve');
  await until(
    () =>
      w.app.seen.some(
        (e) =>
          e.type === 'chat.message' &&
          e.chatId === chatId &&
          JSON.stringify(e).includes(`The person approved \\"${card.request.sensitive.title}`),
      ),
    5000,
    'the chat is told',
  );
  const { status, body } = await subscribe();
  expect(status).toBe(200);
  await reads('active');
  expect(w.app.cards()).toHaveLength(1);

  const { subscription } = body as { subscription: { id: string } };
  expect(
    (
      await w.call(chatId, '/internal/webhooks/unsubscribe', { subscription: subscription.id })
        .answer
    ).status,
  ).toBe(200);
  await reads('done');
}, 40_000);
