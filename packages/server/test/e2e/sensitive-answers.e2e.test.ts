// An agent asks for something sensitive, a person answers on their app, and it runs or does not:
// a request the server runs (renaming a computer) and one the host runs (starting a hidden chat).

import { accessBody } from '../helpers/access-body.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { until } from './harness.js';
import { HOST, startWhole, type Whole } from './whole-host.js';

let w: Whole;
let agent: string;
beforeAll(async () => {
  w = await startWhole();
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  await w.app.settings(accessBody('ask'));
  agent = await w.app.chat('Agent');
});

const rename = (hostName: string, chatId = agent) =>
  w.server(chatId, 'POST', '/api/hosts/rename', { hostId: HOST, hostName });
const spawnHidden = (prompt = 'look around') =>
  w.call(agent, '/internal/spawn', { folder: w.folder, prompt, hidden: true });
const nameNow = () => w.registry.hostName(HOST);
/** How the words told to an agent start, before anything about the action is filled in. */
const startOf = (promptId: string) => PROMPT_CATALOGUE.get(promptId).default.split('"')[0]!;

describe('approved once', () => {
  it('runs what was asked, and the next one is asked about again', async () => {
    const first = rename('Attic');
    const card = await w.app.answers('approve');
    expect(card).toMatchObject({
      chatId: agent,
      request: { sensitive: { area: 'computers', canAlways: true } },
    });
    expect(JSON.stringify(card.request.sensitive.details)).toContain('Attic');
    expect((await first.answer).status).toBe(200);
    expect(nameNow()).toBe('Attic');

    const second = rename('Cellar');
    expect((await w.app.answers('deny')).requestId).not.toBe(card.requestId);
    await second.answer;
    expect(nameNow()).toBe('Attic');
  });

  it('starts what the host starts itself', async () => {
    const asked = spawnHidden();
    expect((await w.app.answers('approve')).request.sensitive.area).toBe('starting-work');
    const { status, body } = await asked.answer;
    expect(status, JSON.stringify(body)).toBe(200);
    expect(w.host().daemon.chatState.get(body['chatId'] as string)).toMatchObject({
      hidden: true,
      spawnedByChatId: agent,
    });
  });
});

it('runs nothing when the person denies it, and tells the agent to carry on without it', async () => {
  const before = { name: nameNow(), chats: w.host().daemon.chatState.list().length };
  const asked = [rename('Loft'), spawnHidden()];
  await w.app.answers('deny');
  await w.app.answers('deny');
  for (const { answer } of asked) {
    const { status, body } = await answer;
    expect(status).toBe(403);
    expect(body['error']).toBe('approval_denied');
    expect(body['message']).toContain(startOf('denial.sensitive-denied'));
  }
  expect({ name: nameNow(), chats: w.host().daemon.chatState.list().length }).toEqual(before);
});

it('asks again when the request repeated is not the one approved', async () => {
  const asked = rename('Shed');
  const card = await w.app.card();
  await asked.leave();
  w.app.answer(card, 'approve');

  const changed = rename('Barn');
  const other = await w.app.card();
  expect(other.requestId).not.toBe(card.requestId);
  w.app.answer(other, 'deny');
  expect((await changed.answer).status).toBe(403);
  expect(nameNow()).not.toBe('Barn');
});

it('keeps what was approved after its call had gone, whatever else the chat asks meanwhile, for one use', async () => {
  const asked = rename('Kept');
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

  // Patch started the turn that was told, so its calls do not wait for the person.
  const waits = async (name: string) =>
    expect((await rename(name).answer).body['error']).toBe('approval_waiting');
  await waits('Between');
  await w.app.answers('approve');
  await until(
    async () => (await rename('Between').answer).status === 200,
    5000,
    'it runs once allowed',
  );
  await waits('Never');
  await w.app.answers('deny');
  expect(nameNow()).toBe('Between');

  const shown = w.app.cards().length;
  expect((await rename('Kept').answer).status).toBe(200);
  expect(nameNow()).toBe('Kept');
  expect(w.app.cards()).toHaveLength(shown);

  await waits('Kept');
  await w.app.answers('deny');
});

it('shows one card for two identical requests at once, and runs one of them', async () => {
  const shown = w.app.cards().length;
  const both = [spawnHidden('the same'), spawnHidden('the same')];
  await w.app.answers('approve');
  const answers = await Promise.all(both.map((c) => c.answer));
  expect(answers.map((a) => a.status).sort()).toEqual([200, 403]);
  expect(answers.find((a) => a.status === 403)!.body['error']).toBe('approval_used');
  expect(w.app.cards()).toHaveLength(shown + 1);
});

it('always allow asks no more about that area in that chat, until the person removes it', async () => {
  const first = rename('One');
  await w.app.answers('approve_with_session_allow');
  expect((await first.answer).status).toBe(200);

  const shown = w.app.cards().length;
  expect((await rename('Two').answer).status).toBe(200);
  expect(nameNow()).toBe('Two');
  expect(w.app.cards()).toHaveLength(shown);
  const listed = (await w.app.rest('GET', '/api/permissions/allowances')).body['allowances'];
  expect(listed).toContainEqual({ chatId: agent, name: 'Agent', areas: ['computers'] });

  // Another area, and another chat, are asked about as before.
  const hidden = spawnHidden();
  await w.app.answers('deny');
  expect((await hidden.answer).status).toBe(403);
  const another = await w.app.chat('Another');
  const byAnother = rename('Three', another);
  expect((await w.app.answers('deny')).chatId).toBe(another);
  expect((await byAnother.answer).status).toBe(403);

  const removed = `/api/permissions/allowances/${agent}/computers`;
  expect((await w.app.rest('DELETE', removed)).status).toBe(200);
  const again = rename('Four');
  await w.app.answers('deny');
  expect((await again.answer).status).toBe(403);
  expect(nameNow()).toBe('Two');
});

it('starts a chat like its own over the API with no card, in the mode new chats get', async () => {
  const shown = w.app.cards().length;
  const own = { hostId: HOST, folder: w.folder, name: 'Helper', prompt: 'look around' };
  const { status, body } = await w.server(agent, 'POST', '/api/chats', own).answer;
  expect(status, JSON.stringify(body)).toBe(202);
  expect(w.app.cards()).toHaveLength(shown);
  expect(w.host().daemon.chatState.get(body['chatId'] as string)?.permissionMode).toBe(
    w.host().daemon.chatState.get(agent)?.permissionMode,
  );
});

it('Off refuses at once with no card, and leaves an agent its own work', async () => {
  await w.app.settings(accessBody('off'));
  const shown = w.app.cards().length;
  for (const { answer } of [rename('Off'), spawnHidden()]) {
    const { status, body } = await answer;
    expect(status).toBe(403);
    expect(body['error']).toBe('sensitive_off');
  }
  const own = await w.call(agent, '/internal/spawn', { folder: w.folder, prompt: 'help' }).answer;
  expect(own.status, JSON.stringify(own.body)).toBe(200);
  expect(w.app.cards()).toHaveLength(shown);
  expect(nameNow()).not.toBe('Off');
});

it('shows what a subagent asks on the chat the person has open, however deep, and names it', async () => {
  const delegate = async (parent: string, title: string): Promise<string> => {
    const made = await w.call(parent, '/internal/delegate', { prompt: 'help', title }).answer;
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    return made.body['id'] as string;
  };
  const child = await delegate(agent, 'Digger');
  const byChild = rename('By a child', child);
  expect(await w.app.answers('approve')).toMatchObject({
    chatId: agent,
    request: { sensitive: { askedBy: 'Digger' } },
  });
  expect((await byChild.answer).status).toBe(200);

  // What a subagent starts is out of the person's sight, so it is asked about.
  const nested = delegate(child, 'Deeper');
  expect(await w.app.answers('approve')).toMatchObject({
    chatId: agent,
    request: { sensitive: { area: 'starting-work', askedBy: 'Digger' } },
  });
  const byNested = rename('By a grandchild', await nested);
  expect(await w.app.answers('approve_with_session_allow')).toMatchObject({
    chatId: agent,
    request: { sensitive: { askedBy: 'Deeper' } },
  });
  expect((await byNested.answer).status).toBe(200);
  expect(nameNow()).toBe('By a grandchild');

  // Always allow is the open chat's, so it covers every subagent under it.
  expect((await rename('Allowed', child).answer).status).toBe(200);
});

it('a list of the whole account waits for the person and is then whole, page after page, and denied is a refusal', async () => {
  const stranger = await w.app.chat('Nothing to do with it');
  const chats = (query: string) => w.server(agent, 'GET', `/api/chats${query}`);
  const listed = ({ body }: { body: Record<string, unknown> }) =>
    (body['chats'] as { chatId: string }[]).map((c) => c.chatId);

  const denied = chats('');
  const card = await w.app.answers('deny');
  expect(card).toMatchObject({
    chatId: agent,
    request: { sensitive: { title: 'See all your chats', canAlways: true } },
  });
  const refused = await denied.answer;
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({ error: 'approval_denied' });
  expect(refused.body['chats']).toBeUndefined();

  const asked = chats('');
  await w.app.answers('approve');
  expect(listed(await asked.answer)).toContain(stranger);
  const shown = w.app.cards().length;
  expect((await chats('?limit=1').answer).status).toBe(200);
  expect(w.app.cards()).toHaveLength(shown);
});
