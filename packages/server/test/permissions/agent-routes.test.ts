// What every route in the table answers a chat's agent, asked for real through its host's link.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalRequired, SENSITIVE_ACTIONS_PROTOCOL, type WireEvent } from '@patch/wire';
import { ROUTES, type RouteAccess } from '../../src/caller/routes.js';
import { callerRig } from '../helpers/caller-rig.js';

const AGENT = 'chat-a';
const OTHER = 'chat-b';
const SCRIPT = { type: 'script', command: 'true', folder: '/work', hostId: 'host-a' };

describe('every route, asked for by an agent', () => {
  let rig: Awaited<ReturnType<typeof callerRig>>;
  let hostKey: { authorization: string };
  let web: { authorization: string };
  beforeAll(async () => {
    rig = await callerRig({ hostAnswerWaitMs: 10 });
    rig.hostLink.protocol = SENSITIVE_ACTIONS_PROTOCOL;
    hostKey = await rig.host('host-a');
    rig.hostLink.addOnlineHost('host-a');
    web = await rig.surface('web');
    for (const chatId of [AGENT, OTHER]) {
      await rig.hostLink.emit(
        { type: 'chat.spawned', hostId: 'host-a', chatId, folder: '/work' } as WireEvent,
        'host-a',
      );
    }
  });
  afterAll(() => rig.close());

  const asked = Object.entries<RouteAccess>(ROUTES).filter(([, access]) => access !== 'public');
  const setMode = async (sensitiveActions: 'ask' | 'off') => {
    const res = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: web,
      payload: { sensitiveActions },
    });
    expect(res.statusCode).toBe(200);
  };
  /** The route with another chat, or a made-up id, wherever it names a thing. */
  const pathOf = (route: string) =>
    route
      .replace(/^(\/api\/chats\/):\w+/, `$1${OTHER}`)
      .replace(/:hostId/g, 'host-away')
      .replace(/:\w+/g, 'thing-1')
      .replace(/\*$/, 'thing-1');
  const ask = (key: string, body = {}, query = '') => {
    const [method, route] = key.split(' ') as [string, string];
    return rig.bridge(
      'host-a',
      method,
      pathOf(route) + query,
      method === 'GET' ? undefined : body,
      AGENT,
    );
  };
  // Ten may wait in one chat.
  const cancel = async (approvalId: string) => {
    const cancelled = await rig.app.inject({
      method: 'POST',
      url: '/api/permissions/cancel',
      headers: hostKey,
      payload: { approvalId },
    });
    expect(cancelled.json()).toEqual({ ok: true, cancelled: true });
  };

  it('is a card a person can read, a plain refusal, or open: never an error', async () => {
    await setMode('ask');
    const cards: string[] = [];
    for (const [key] of asked) {
      const { status, body } = await ask(key);
      expect(status, `${key}: ${JSON.stringify(body)}`).toBeLessThan(500);
      if ((body as { error?: string } | null)?.error !== 'approval_required') continue;
      const { approvalId, card } = ApprovalRequired.parse(body);
      cards.push(key);
      expect(card.title, key).not.toMatch(/undefined|\[object/);
      expect(JSON.stringify(card), key).not.toMatch(/undefined|\[object/);
      await cancel(approvalId);
    }
    expect(cards.length).toBeGreaterThan(asked.length / 2);
  }, 120_000);

  it('names on the card whatever a request holds that its subject does not know', async () => {
    await setMode('ask');
    // Something of every field a subject cannot do without, so that most routes reach a card.
    const body = {
      ...{ hostId: 'host-a', folder: '/work', path: '/work/a', content: 'b', to: '/work/c' },
      ...{
        message: 'hello',
        chatId: OTHER,
        op: 'start',
        name: 'n',
        label: 'l',
        url: 'https://a.b',
      },
      ...{ id: 'thing-1', componentId: 'c', hostName: 'h', server: 's', tool: 't', device: 'd' },
      ...{ snoozedUntil: null, full: true, action: 'archive', target: { ids: [OTHER] } },
      unheardOf: true,
    };
    let cards = 0;
    for (const [key] of asked.filter(([key]) => !key.startsWith('GET '))) {
      const res = await ask(key, body);
      if ((res.body as { error?: string } | null)?.error !== 'approval_required') continue;
      const { approvalId, card } = ApprovalRequired.parse(res.body);
      expect(JSON.stringify(card), key).toContain('unheardOf');
      cards++;
      await cancel(approvalId);
    }
    expect(cards).toBeGreaterThan(80);
  }, 120_000);

  it('names on the card whatever a query holds that its subject does not know', async () => {
    await setMode('ask');
    const fields = { hostId: 'host-a', dir: '/work', path: '/work/a', url: 'https://a.b' };
    const query = `?${new URLSearchParams({ ...fields, unheardOf: 'yes' }).toString()}`;
    const unnamed: string[] = [];
    let cards = 0;
    for (const [key] of asked) {
      const res = await ask(key, { message: 'hello', path: '/work/a', name: 'n' }, query);
      if ((res.body as { error?: string } | null)?.error !== 'approval_required') continue;
      const { approvalId, card } = ApprovalRequired.parse(res.body);
      if (!JSON.stringify(card).includes('unheardOf')) unnamed.push(key);
      cards++;
      await cancel(approvalId);
    }
    // One approval of these is good for every search and page, and their cards say so.
    expect(unnamed).toEqual(['GET /api/chats', 'GET /api/activity', 'GET /api/jobs']);
    expect(cards).toBeGreaterThan(asked.length / 2);
  }, 120_000);

  it('asks no more of a read for its query, which picks a part of what is read', async () => {
    await setMode('ask');
    const read = (chatId: string) =>
      rig.bridge('host-a', 'GET', `/api/chats/${chatId}/history?limit=5`, undefined, AGENT);
    expect((await read(AGENT)).status).toBe(200);
    const { approvalId, card } = ApprovalRequired.parse((await read(OTHER)).body);
    expect(card).toMatchObject({ area: 'other-chats', canAlways: true });
    expect(card.details).toContainEqual({ label: 'Which part', value: 'limit: 5', kind: 'quote' });
    await cancel(approvalId);
  });

  it('raises no card when sensitive actions are off', async () => {
    await setMode('off');
    for (const [key] of asked) {
      const { body } = await ask(key);
      expect((body as { error?: string } | null)?.error, key).not.toBe('approval_required');
    }
  }, 120_000);

  it('asks before writing to the Manager, though it has no row until it is written to', async () => {
    await setMode('off');
    const res = await rig.bridge(
      'host-a',
      'POST',
      '/api/threads/manager/send-to',
      { message: 'hello' },
      AGENT,
    );
    expect(res.body).toMatchObject({ error: 'sensitive_off' });
  });

  it('never: what decides who is allowed, and answering for a person', async () => {
    await setMode('ask');
    for (const [method, path, body] of [
      ['PATCH', '/api/settings', { sensitiveActions: 'always' }],
      ['PATCH', '/api/settings/shared', { sensitiveActions: 'always' }],
      ['PATCH', '/api/settings/shared', { agentsControlChats: true }],
      ['DELETE', `/api/permissions/allowances/${AGENT}/chats`, undefined],
      ['POST', '/api/views/agent', { chatId: OTHER }],
      ['POST', '/api/reports/agent', { chatId: OTHER, title: 'a', body: 'b' }],
      // Its own host holds the commands a chat writes into a job.
      ['POST', '/api/jobs', { name: 'j', action: SCRIPT }],
      ['POST', '/api/jobs', { name: 'j', action: { type: 'spawn' }, gate: SCRIPT }],
      ['PATCH', '/api/jobs/j1', { action: SCRIPT }],
      ['POST', '/api/jobs/j1/run', { draft: { action: SCRIPT } }],
      ['POST', '/api/jobs/gate-test', { gate: SCRIPT }],
      // A host takes the server over with these, the account's signing key among them.
      ['GET', '/api/server-move/keys?moveId=m1', undefined],
      ['POST', '/api/server-move/commit', {}],
    ] as const) {
      const res = await rig.bridge('host-a', method, path, body, AGENT);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body, `${method} ${path}`).toMatchObject({ error: 'never_for_agents' });
    }
  });

  it('lists every chat to the host itself, and asks for an agent', async () => {
    await rig.hostLink.emit(
      {
        type: 'chat.spawned',
        hostId: 'host-a',
        chatId: 'chat-child',
        folder: '/work',
        parentChatId: AGENT,
      } as WireEvent,
      'host-a',
    );
    const ids = async () => {
      const res = await rig.bridge('host-a', 'GET', '/api/chats');
      expect(res.status).toBe(200);
      return (res.body as { chats: { chatId: string }[] }).chats.map((c) => c.chatId).sort();
    };
    const asked = await rig.bridge('host-a', 'GET', '/api/chats', undefined, AGENT);
    expect(asked.body).toMatchObject({ error: 'approval_required' });
    expect(await ids()).toEqual([AGENT, OTHER, 'chat-child']);
  });

  it('an agent that may read the settings is not handed the secrets in them', async () => {
    const patch = (payload: object) =>
      rig.app.inject({ method: 'PATCH', url: '/api/settings', headers: web, payload });
    const env = JSON.stringify({ env: { TOKEN: 'secret-in-env' } });
    expect((await patch({ sensitiveActions: 'always', claudeSettingsJson: env })).statusCode).toBe(
      200,
    );
    for (const path of ['/api/settings', '/api/settings/shared']) {
      const res = await rig.bridge('host-a', 'GET', path, undefined, AGENT);
      expect(res.status, path).toBe(200);
      expect(JSON.stringify(res.body), path).not.toContain('secret-in-env');
    }
    const own = await rig.app.inject({ url: '/api/settings/shared', headers: web });
    expect(own.body).toContain('secret-in-env');
  });
});
