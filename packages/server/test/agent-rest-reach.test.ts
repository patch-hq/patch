// The server holds an agent to the account switch `agentsControlChats` on its REST routes itself
// (spec/03 § Cross-chat tools), so a host that relays an agent's request without checking opens nothing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NEEDS_PERSON_ERROR, type WireEvent } from '@patch/wire';
import { callerRig } from './helpers/caller-rig.js';

type Rig = Awaited<ReturnType<typeof callerRig>>;

const HOST = 'host-a';
const OTHER = 'host-b';
const AGENT = 'agent-a';

const ACROSS_ACCOUNT: Array<[method: string, path: string, body?: object]> = [
  ...[HOST, OTHER].flatMap((h): Array<[string, string, object?]> => {
    const files = `/api/hosts/${h}/files`;
    return [
      ['GET', `${files}?path=/tmp`],
      ['GET', `${files}/content?path=/tmp/a`],
      ['GET', `${files}/head?path=/tmp/a`],
      ['GET', `${files}/status?path=/tmp/a`],
      ['GET', `${files}/raw?path=/tmp/a.png`],
      ['GET', `${files}/places`],
      ['GET', `${files}/recent`],
      ['PUT', `${files}/content`, { path: '/tmp/a', content: 'x', baseVersion: 'v' }],
      ['POST', `${files}/create`, { path: '/tmp/a' }],
      ['POST', `${files}/mkdir`, { path: '/tmp/d' }],
      ['POST', `${files}/delete`, { path: '/tmp/a' }],
      ['POST', `${files}/rename`, { path: '/tmp/a', to: '/tmp/b' }],
      ['GET', `/api/folders/browse?hostId=${h}`],
      ['POST', `/api/folders/create?hostId=${h}&dir=/tmp/new`],
      ['POST', `/api/browser-use/${h}/stop`],
    ];
  }),
  ['GET', '/api/browser-use'],
  ['GET', '/api/memories'],
  ['GET', '/api/memories/m1'],
];

describe('an agent’s REST calls, held to the account switch by the server', () => {
  let rig: Rig;
  let person: { authorization: string };

  beforeAll(async () => {
    rig = await callerRig();
    for (const host of [HOST, OTHER]) {
      await rig.host(host);
      rig.hostLink.addOnlineHost(host);
    }
    person = await rig.surface('web');
    const chats: Array<[chatId: string, hostId: string, parentChatId?: string]> = [
      [AGENT, HOST],
      ['child', OTHER, AGENT],
      ['stranger', HOST],
      ['elsewhere', OTHER],
    ];
    for (const [chatId, hostId, parentChatId] of chats) {
      await rig.hostLink.emit(
        {
          type: 'chat.spawned',
          hostId,
          chatId,
          folder: '/tmp/chat',
          ...(parentChatId === undefined ? {} : { parentChatId }),
        } as WireEvent,
        hostId,
      );
    }
    await rig.chatState.settled();
    await rig.store.records.append(
      chats.map(
        ([chatId], i) =>
          ({
            type: 'chat.message',
            chatId,
            seq: 0,
            role: 'user',
            content: `said in ${chatId}`,
            createdAt: 2000 + i,
          }) as WireEvent,
      ),
    );
  });
  afterAll(() => rig.close());

  const setSwitch = async (on: boolean) => {
    const res = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: person,
      payload: { agentsControlChats: on },
    });
    expect(res.statusCode).toBe(200);
  };

  const listed = async (from: string, asking?: string) => {
    const res = await rig.bridge(from, 'GET', '/api/chats', undefined, asking);
    expect(res.status).toBe(200);
    return (res.body as { chats: { chatId: string }[] }).chats.map((c) => c.chatId).sort();
  };
  const activity = async (from: string, asking?: string) => {
    const path = '/api/activity?since=1000&until=9000';
    const res = await rig.bridge(from, 'GET', path, undefined, asking);
    expect(res.status).toBe(200);
    return (res.body as { messages: { chatId: string }[] }).messages.map((m) => m.chatId).sort();
  };
  const EVERY = [AGENT, 'child', 'elsewhere', 'stranger'];

  it('switch off: files, folders, browser use and memories are refused, and no host is asked', async () => {
    await setSwitch(false);
    const before = rig.hostLink.sent.length;
    for (const [method, path, body] of ACROSS_ACCOUNT) {
      const res = await rig.bridge(HOST, method, path, body, AGENT);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: 'forbidden' });
    }
    const asked = rig.hostLink.sent.slice(before).map((s) => s.event.type);
    expect(asked.filter((type) => type !== 'patch.api.response')).toEqual([]);
  });

  it('switch off: the chat list and activity show the agent its lineage and nothing else', async () => {
    await setSwitch(false);
    expect(await listed(HOST, AGENT)).toEqual([AGENT, 'child']);
    expect(await activity(HOST, AGENT)).toEqual([AGENT, 'child']);
    // The agent is on host-a: host-b naming it is shown nothing.
    expect(await listed(OTHER, AGENT)).toEqual([]);
    expect(await activity(OTHER, AGENT)).toEqual([]);
  });

  it('switch off: artifacts are listed for a chat the agent reaches and no other', async () => {
    await setSwitch(false);
    const list = (chatId: string) =>
      rig.bridge(HOST, 'GET', `/api/chats/${chatId}/artifacts`, undefined, AGENT);
    expect((await list('child')).status).toBe(200);
    expect((await list('stranger')).status).toBe(403);
    expect((await list('elsewhere')).status).toBe(403);
  });

  it('switch on: jobs are still closed to an agent here, so its host holds every job it writes', async () => {
    await setSwitch(true);
    for (const [method, path] of [
      ['POST', '/api/jobs'],
      ['PATCH', '/api/jobs/j1'],
      ['POST', '/api/jobs/j1/enable'],
      ['POST', '/api/jobs/j1/run'],
    ] as const) {
      const res = await rig.bridge(HOST, method, path, {}, AGENT);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: NEEDS_PERSON_ERROR });
    }
  });

  it('the host itself, and an agent with the switch on, are shown the whole account', async () => {
    await setSwitch(false);
    expect(await listed(HOST)).toEqual(EVERY);
    expect(await activity(HOST)).toEqual(EVERY);
    expect((await rig.bridge(HOST, 'GET', '/api/memories')).status).toBe(200);
    await setSwitch(true);
    expect(await listed(HOST, AGENT)).toEqual(EVERY);
    expect(await activity(HOST, AGENT)).toEqual(EVERY);
    expect((await rig.bridge(HOST, 'GET', '/api/memories', undefined, AGENT)).status).toBe(200);
  });
});
