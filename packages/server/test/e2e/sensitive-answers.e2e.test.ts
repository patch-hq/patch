// An agent asks for something that changes Patch, a person answers on their app, and it runs or does not:
// a request the server runs (renaming a computer) and one the host runs (starting a hidden chat).

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accessAll } from '../helpers/access-body.js';
import { until } from './harness.js';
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

const rename = (hostName: string, chatId = agent) =>
  w.server(chatId, 'POST', '/api/hosts/rename', { hostId: HOST, hostName });
const spawnHidden = (prompt = 'look around') =>
  w.call(agent, '/internal/spawn', { folder: w.folder, prompt, hidden: true });
const nameNow = () => w.registry.hostName(HOST);
const settingNow = async () =>
  ((await w.app.rest('GET', '/api/settings/shared')).body['settings'] as Record<string, unknown>)[
    'agentAccess'
  ];

describe('asked, and allowed once', () => {
  it('runs what was asked, and the next one is asked about again', async () => {
    const first = rename('Attic');
    const card = await w.app.answers('approve');
    expect(card).toMatchObject({
      chatId: agent,
      request: { access: { request: 'computer.change' } },
    });
    expect(JSON.stringify(card.request.access.details)).toContain('Attic');
    expect((await first.answer).status).toBe(200);
    expect(nameNow()).toBe('Attic');

    const second = rename('Cellar');
    expect((await w.app.answers('deny')).requestId).not.toBe(card.requestId);
    await second.answer;
    expect(nameNow()).toBe('Attic');
  });

  it('starts what the host starts itself', async () => {
    const asked = spawnHidden();
    expect((await w.app.answers('approve')).request.access.group).toBe('patch');
    const { status, body } = await asked.answer;
    expect(status, JSON.stringify(body)).toBe(200);
    expect(w.host().daemon.chatState.get(body['chatId'] as string)).toMatchObject({
      hidden: true,
      spawnedByChatId: agent,
    });
  });

  it('shows one card for two identical requests at once, and runs one of them', async () => {
    const shown = w.app.cards().length;
    const both = [spawnHidden('the same'), spawnHidden('the same')];
    await w.app.answers('approve');
    const answers = await Promise.all(both.map((c) => c.answer));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 403]);
    expect(w.app.cards()).toHaveLength(shown + 1);
  });

  it('asks again when the request repeated is not the one approved', async () => {
    const asked = rename('Shed');
    const card = await w.app.card();
    await asked.leave();
    w.app.answer(card, 'approve');
    await until(() => nameNow() === 'Shed', 5000, 'the kept request runs');

    const changed = rename('Barn');
    const other = await w.app.card();
    expect(other.requestId).not.toBe(card.requestId);
    w.app.answer(other, 'deny');
    expect((await changed.answer).status).toBe(403);
    expect(nameNow()).toBe('Shed');
  });
});

describe('denied', () => {
  it('runs nothing, and tells the agent the reason that was typed', async () => {
    const before = { name: nameNow(), chats: w.host().daemon.chatState.list().length };
    const asked = [rename('Loft'), spawnHidden()];
    await w.app.answers('deny', { reason: 'not now' });
    await w.app.answers('deny');
    const [renamed, spawned] = await Promise.all(asked.map((a) => a.answer));
    for (const { status, body } of [renamed!, spawned!]) {
      expect(status).toBe(403);
      expect(body['error']).toBe('approval_denied');
    }
    expect(JSON.stringify(renamed!.body) + JSON.stringify(spawned!.body)).toContain('not now');
    expect({ name: nameNow(), chats: w.host().daemon.chatState.list().length }).toEqual(before);
  });
});

describe('allowed at a wider level', () => {
  it('this chat: asks no more about the group in that chat, and not in another', async () => {
    const first = rename('One');
    const card = await w.app.card();
    expect(card.request.levels?.map((l) => l.level)).toContain('chat');
    w.app.answer(card, 'approve', { level: 'chat' });
    expect((await first.answer).status).toBe(200);

    const shown = w.app.cards().length;
    expect((await rename('Two').answer).status).toBe(200);
    expect(nameNow()).toBe('Two');
    expect(w.app.cards()).toHaveLength(shown);
    expect((await w.app.rest('GET', `/api/permissions/chats/${agent}`)).body).toEqual({
      groups: ['patch'],
    });

    const another = await w.app.chat('Another');
    const byAnother = rename('Three', another);
    expect((await w.app.answers('deny')).chatId).toBe(another);
    expect((await byAnother.answer).status).toBe(403);

    expect((await w.app.rest('DELETE', `/api/permissions/chats/${agent}/patch`)).status).toBe(200);
    const again = rename('Four');
    await w.app.answers('deny');
    expect((await again.answer).status).toBe(403);
    expect(nameNow()).toBe('Two');
  });

  it('all agents: sets the group to Allow, and any chat runs it unasked', async () => {
    const first = rename('Everyone');
    const card = await w.app.card();
    expect(card.request.levels?.map((l) => l.level)).toContain('all-agents');
    w.app.answer(card, 'approve', { level: 'all-agents' });
    expect((await first.answer).status).toBe(200);
    expect(await settingNow()).toMatchObject({ patch: 'allow' });

    const shown = w.app.cards().length;
    const another = await w.app.chat('Another');
    expect((await rename('Anyone', another).answer).status).toBe(200);
    expect(w.app.cards()).toHaveLength(shown);
  });

  it('is refused at a level the request did not offer', async () => {
    const asked = rename('Unoffered');
    const card = await w.app.card();
    w.app.answer(card, 'approve', { level: 'job' });
    await until(
      () => w.app.seen.some((e) => e.type === 'chat.error'),
      5000,
      'the answer is refused',
    );
    w.app.answer(card, 'deny');
    expect((await asked.answer).status).toBe(403);
    expect(nameNow()).not.toBe('Unoffered');
  });
});

describe('when nothing is asked', () => {
  it('Off refuses at once with no card, and leaves an agent its own work', async () => {
    await w.app.settings(accessAll('off'));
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

  it('Allow runs it with no card', async () => {
    await w.app.settings(accessAll('always'));
    const shown = w.app.cards().length;
    expect((await rename('Unasked').answer).status).toBe(200);
    expect(w.app.cards()).toHaveLength(shown);
  });

  it('starts a chat like its own over the API with no card, in the mode new chats get', async () => {
    const shown = w.app.cards().length;
    const own = { hostId: HOST, folder: w.folder, name: 'Helper', prompt: 'look around' };
    const { status, body } = await w.server(agent, 'POST', '/api/chats', own).answer;
    expect(status, JSON.stringify(body)).toBe(202);
    expect(w.app.cards()).toHaveLength(shown);
  });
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
    request: { access: { askedBy: 'Digger' } },
  });
  expect((await byChild.answer).status).toBe(200);

  const nested = delegate(child, 'Deeper');
  expect(await w.app.answers('approve')).toMatchObject({
    chatId: agent,
    request: { access: { group: 'patch', askedBy: 'Digger' } },
  });
  const byNested = rename('By a grandchild', await nested);
  w.app.answer(await w.app.card(), 'approve', { level: 'chat' });
  expect((await byNested.answer).status).toBe(200);

  // The level is the open chat's, so it covers every subagent under it.
  expect((await rename('Allowed', child).answer).status).toBe(200);
});

it('a list of the whole account waits for the person and is then whole, and denied is a refusal', async () => {
  const stranger = await w.app.chat('Nothing to do with it');
  const chats = (query: string) => w.server(agent, 'GET', `/api/chats${query}`);
  const listed = ({ body }: { body: Record<string, unknown> }) =>
    (body['chats'] as { chatId: string }[]).map((c) => c.chatId);

  const denied = chats('');
  const card = await w.app.answers('deny');
  expect(card).toMatchObject({
    chatId: agent,
    request: { access: { title: 'See your chats' } },
  });
  const refused = await denied.answer;
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({ error: 'approval_denied' });
  expect(refused.body['chats']).toBeUndefined();

  const asked = chats('');
  await w.app.answers('approve');
  expect(listed(await asked.answer)).toContain(stranger);
});
