// What every route in the table answers a chat's agent, asked for real through its host's link.

import { accessAll, accessBody } from '../helpers/access-body.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AGENT_ACCESS_PROTOCOL, type WireEvent } from '@patch/wire';
import { ApprovalRequired, REQUESTS } from '@patch/wire/access';
import { ROUTES, type RouteAccess } from '../../src/caller/routes.js';
import { Bodies } from '../../src/jobs/webhook/rpc-bridge.js';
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
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
    hostKey = await rig.host('host-a');
    rig.hostLink.realPath = (path) => path;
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
  const setMode = async (sensitiveActions: 'ask' | 'off' | 'always') => {
    const res = await rig.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: web,
      payload: accessAll(sensitiveActions),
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
    // A query shows on the card, whatever it picks.
    expect(unnamed).toEqual([]);
    expect(cards).toBeGreaterThan(asked.length / 2);
  }, 120_000);

  it('asks no more of a read for its query, which picks a part of what is read', async () => {
    await setMode('ask');
    const read = (chatId: string) =>
      rig.bridge('host-a', 'GET', `/api/chats/${chatId}/history?limit=5`, undefined, AGENT);
    expect((await read(AGENT)).status).toBe(200);
    const { approvalId, card, levels } = ApprovalRequired.parse((await read(OTHER)).body);
    expect(card).toMatchObject({ request: 'chat.read', group: 'patch' });
    expect(levels.map((l) => l.level)).toContain('chat');
    expect(card.details).toContainEqual({ label: 'Sent: limit', value: '5', kind: 'quote' });
    await cancel(approvalId);
  });

  describe('and every operation of the webhook tool', () => {
    type Op = keyof typeof Bodies;
    let n = 0;
    const answer = async (op: Op, body: object, asking: { restricted?: true } = {}) => {
      const requestId = `w${++n}`;
      await rig.hostLink.emit(
        {
          type: 'patch.webhooks.request',
          requestId,
          chatId: AGENT,
          op,
          body,
          ...asking,
        } as WireEvent,
        'host-a',
      );
      return vi.waitFor(() => {
        for (const { event } of rig.hostLink.sent) {
          if (event.type === 'patch.webhooks.response' && event.requestId === requestId)
            return event;
        }
        throw new Error(`no answer to ${op}`);
      });
    };
    const SECRET = 'whsec "one"';
    let webhook: string;
    let subscription: string;
    beforeAll(async () => {
      await setMode('always');
      const made = async (op: Op, body: object) => {
        const { ok, result, error } = await answer(op, body);
        expect(ok, JSON.stringify(error)).toBe(true);
        return result as Record<'webhook' | 'subscription', { id: string }>;
      };
      webhook = (await made('create', { name: 'Phone', sender: 'bearer', secret: SECRET })).webhook
        .id;
      await made('group_create', { name: 'Home' });
      const listens = { webhook: 'Phone', filter: 'true', description: 'any' };
      subscription = (await made('subscribe', listens)).subscription.id;
      await setMode('ask');
    });

    it('names every field on the card, or asks nobody', async () => {
      const check = { type: 'token', from: { in: 'header', name: 'x-check-field' } };
      const handshake = { type: 'saveSecret', field: 'handshake-field' };
      const other = { sender: 'other', secret: SECRET, check, handshake };
      const page = { filter: 'payload.a', since: '2026-01-02', last: 17, limit: 18, cursor: 'c-1' };
      const wake = { filter: 'payload.b', description: 'wakes it' };
      /** A body for each way to call it, which between them send every field it takes. */
      const CALLS: Record<Op, object[]> = {
        list: [{ group: 'Home' }],
        get: [{ webhook: 'Phone' }, { webhook: 'Phone', showSecret: true }],
        create: [{ name: 'New one', groups: ['Home'], ...other }],
        update: [{ webhook: 'Phone', name: 'New one', ...other }],
        rotate: [{ webhook: 'Phone', keepOldFor: '24h' }],
        end_previous_secret: [{ webhook: 'Phone' }],
        delete: [{ webhook: 'Phone' }],
        groups: [{}],
        group_create: [{ name: 'New one', webhooks: ['Phone'] }],
        group_rename: [{ group: 'Home', name: 'New one' }],
        group_delete: [{ group: 'Home' }],
        group_add: [{ group: 'Home', webhooks: ['Phone'] }],
        group_remove: [{ group: 'Home', webhooks: ['Phone'] }],
        requests: [
          { webhook: 'Phone', ...page },
          { group: 'Home', ...page },
        ],
        request: [{ id: await received() }],
        subscribe: [
          { webhook: 'Phone', ...wake },
          { group: 'Home', ...wake },
        ],
        subscription_update: [{ subscription, ...wake }],
        subscriptions: [{}],
        unsubscribe: [{ subscription: 'none' }],
      };
      // A secret is never shown, showing one is the card's title, and a subscription is named by what it is on.
      const SAID: Record<string, string> = {
        secret: '(not shown)',
        showSecret: 'See a webhook’s secret',
        subscription: 'Phone',
      };
      const asks: string[] = [];
      for (const [op, bodies] of Object.entries(CALLS) as [Op, object[]][]) {
        const sent = new Set(bodies.flatMap((body) => Object.keys(body)));
        expect([...sent].sort(), op).toEqual(Object.keys(Bodies[op].shape).sort());
        for (const body of bodies) {
          const { access } = await answer(op, body);
          if (access === undefined) continue;
          const { approvalId, card } = ApprovalRequired.parse(access);
          const says = [card.title, ...card.details.map((d) => d.value)].join('\n');
          for (const [field, value] of Object.entries(body)) {
            for (const word of SAID[field] ? [SAID[field]] : words(value)) {
              expect(says, `${op}: ${field}`).toContain(word);
            }
          }
          asks.push(op);
          await cancel(approvalId);
        }
      }
      const unasked = Object.keys(CALLS).filter((op) => !asks.includes(op));
      expect(unasked).toEqual(['list', 'groups', 'subscriptions', 'unsubscribe']);
    });

    it('gives no address away unasked to a turn outside content started', async () => {
      const reads = [
        ['list', {}],
        ['groups', {}],
        ['get', { webhook: 'Phone' }],
      ] as const;
      for (const [op, body] of reads) {
        const ordinary = await answer(op, body);
        expect(ordinary.ok, op).toBe(true);
        const outside = await answer(op, body, { restricted: true });
        // The card, which only the host is sent, says which webhook it is.
        expect([outside.ok, outside.result], op).toEqual([false, undefined]);
        expect(outside.error?.message, op).not.toContain(webhook);
        await cancel(ApprovalRequired.parse(outside.access).approvalId);
      }
      const own = await answer('subscriptions', {}, { restricted: true });
      expect(own.result).toMatchObject({
        subscriptions: [{ id: subscription, webhook: { name: 'Phone' } }],
      });
      expect(JSON.stringify(own)).not.toContain(webhook);
    });

    /** Each plain value in it, however deep. */
    const words = (value: unknown): string[] =>
      value !== null && typeof value === 'object'
        ? Object.values(value).flatMap(words)
        : [String(value)];
    /** A request the webhook has kept. */
    const received = async () => {
      const sent = await rig.app.inject({
        method: 'POST',
        url: `/api/webhooks/${webhook}`,
        headers: { authorization: `Bearer ${SECRET}` },
        payload: {},
      });
      expect(sent.statusCode).toBeLessThan(300);
      const log = await rig.app.inject({ url: `/api/addresses/${webhook}/requests`, headers: web });
      return (log.json() as { requests: { id: string }[] }).requests[0]!.id;
    };

    it('shows no secret of a webhook that a filter holds, by the tool or by the route', async () => {
      const filter = `payload.token = ${JSON.stringify(SECRET)}`;
      const route = `/api/addresses/${webhook}/requests?${new URLSearchParams({ filter, last: '5' }).toString()}`;
      const wake = { webhook: 'Phone', filter, description: 'any' };
      for (const asked of [
        (await answer('requests', { webhook: 'Phone', filter })).access,
        (await answer('requests', { webhook: 'Phone', filter, last: 5 })).access,
        (await answer('subscribe', wake)).access,
        (await rig.bridge('host-a', 'GET', route, undefined, AGENT)).body,
      ]) {
        const { approvalId, card } = ApprovalRequired.parse(asked);
        const says = card.details.map((d) => d.value).join('\n');
        expect(says).toContain('payload.token');
        expect(says).toContain('••••');
        expect(says).not.toContain('whsec');
        await cancel(approvalId);
      }
    });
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

  it('asks, whatever is always allowed, before the device check would end', async () => {
    const person = (experimentalComputerUse: boolean) =>
      rig.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: web,
        payload: { experimentalComputerUse },
      });
    await setMode('always');
    await person(true);
    for (const [method, path, body] of [
      ['PATCH', '/api/settings', { experimentalComputerUse: false }],
      ['PATCH', '/api/settings/shared', { experimentalComputerUse: false, addressWord: 'w' }],
      ['PUT', '/api/browser-use/host-a/screen-mode', { mode: 'disabled' }],
    ] as const) {
      const res = await rig.bridge('host-a', method, path, body, AGENT);
      expect(res.body, path).toMatchObject({ error: 'approval_required' });
    }
    const read = await rig.app.inject({ url: '/api/settings/shared', headers: web });
    expect(read.json().settings.experimentalComputerUse).toBe(true);
    // The rest of these share this server, and set its mode without a check.
    expect((await person(false)).statusCode).toBe(200);
  });

  it('asks every time, under any setting, to change what agents may do, and is never the one to answer for a person', async () => {
    for (const mode of ['ask', 'always'] as const) {
      await setMode(mode);
      for (const [method, path, body] of [
        ['PATCH', '/api/settings', accessBody('always')],
        ['PATCH', '/api/settings/shared', { ...accessBody('always'), addressWord: 'w' }],
        ['PATCH', '/api/settings', { outsideContent: 'settings' }],
      ] as const) {
        const res = await rig.bridge('host-a', method, path, body, AGENT);
        const { approvalId, levels, card } = ApprovalRequired.parse(res.body);
        expect(levels, `${mode} ${path}`).toEqual([]);
        if ('outsideContent' in body)
          expect(card.details.map((d) => `${d.label}: ${d.value}`)).toEqual([
            'Setting: Work started by webhooks',
            'To: Use my settings',
          ]);
        await cancel(approvalId);
      }
      for (const [method, path, body] of [
        ['POST', '/api/chats/chat-b/decisions/d1', { action: 'approve' }],
        ['PUT', '/api/tv/pin', { pin: '7291' }],
      ] as const) {
        const res = await rig.bridge('host-a', method, path, body, AGENT);
        expect(res.body, `${mode} ${path}`).toMatchObject({ error: 'never_for_agents' });
      }
    }
    await setMode('ask');
    const { body } = await rig.bridge(
      'host-a',
      'DELETE',
      `/api/permissions/chats/${AGENT}/patch`,
      undefined,
      AGENT,
    );
    expect(body).toMatchObject({ error: 'never_for_agents' });
  });

  it('refuses what is no action of an agent: a host taking over, and what its own host does for it', async () => {
    await setMode('always');
    for (const [method, path, body] of [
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

  it('asks for a route only a caller that may mint can use', async () => {
    await setMode('ask');
    const minting = asked.filter(
      ([, access]) =>
        typeof access === 'object' && 'scopes' in access && String(access.scopes) === 'mint',
    );
    expect(minting.map(([key]) => key)).toContain('POST /api/server-move');
    for (const [key] of minting) {
      const { body } = await ask(key, { hostId: 'host-a', to: 'host-a', message: 'm' });
      if ((body as { error?: string }).error === 'never_for_agents') continue;
      const { approvalId } = ApprovalRequired.parse(body);
      await cancel(approvalId);
    }
  });

  it('asks to move the TV’s bedtime, naming both ends of it', async () => {
    await setMode('ask');
    const { body } = await ask('PUT /api/tv/bedtime', { start: '23:00', end: null });
    const { approvalId, card } = ApprovalRequired.parse(body);
    expect(card).toMatchObject({ request: 'device.show' });
    expect(card.details.map((d) => d.value)).toContain('Bedtime from 23:00 to 07:00');
    await cancel(approvalId);
  });

  it('names the webhook a job is to listen to, as the hook tools do', async () => {
    await setMode('ask');
    const body = {
      ...{ name: 'j', action: { type: 'spawn', prompt: 'p', folder: '/work', hostId: 'host-a' } },
      trigger: { type: 'webhook', address: 'address-1' },
    };
    const { approvalId, card } = ApprovalRequired.parse((await ask('POST /api/jobs', body)).body);
    // The second title: hearing what that webhook receives is asked for as itself.
    expect(JSON.stringify(card)).toContain(REQUESTS['webhook.wake'].title);
    await cancel(approvalId);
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

  it('a subagent does these to the chat it works for unasked, all of them reads, and nothing else', async () => {
    await setMode('ask');
    for (const chat of [{ chatId: 'parent' }, { chatId: 'helper', subagentOf: 'parent' }]) {
      const spawned = { type: 'chat.spawned', hostId: 'host-a', folder: '/work', ...chat };
      await rig.hostLink.emit(spawned as WireEvent, 'host-a');
    }
    const free: string[] = [];
    for (const [key] of asked) {
      const [method, route] = key.split(' ') as [string, string];
      if (!/^\/api\/chats\/:/.test(route)) continue;
      const path = route.replace(/:\w+/, 'parent').replace(/:\w+/g, 'thing-1');
      const body = method === 'GET' ? undefined : {};
      const before = rig.hostLink.sent.length;
      const answered = rig
        .bridge('host-a', method, path, body, 'helper')
        .then(({ body }) => body as { error?: string; approvalId?: string } | null);
      // What is let through may wait on the parent's computer, which never answers here.
      const passedOn = vi.waitFor(() => {
        expect(rig.hostLink.sent.slice(before)).toContainEqual(
          expect.objectContaining({ event: expect.objectContaining({ chatId: 'parent' }) }),
        );
        return null;
      }, 2_500);
      const answer = await Promise.any([answered, passedOn]);
      if (answer?.approvalId !== undefined) await cancel(answer.approvalId);
      // One it could not read was asked of nobody, and did nothing.
      else if (!['never_for_agents', 'invalid_input'].includes(answer?.error ?? '')) free.push(key);
    }
    expect(free.sort()).toEqual([
      'GET /api/chats/:chatId/artifact/:artifactId/share',
      'GET /api/chats/:chatId/context',
      'GET /api/chats/:chatId/context/blob/:sha',
      'GET /api/chats/:chatId/jobs',
      'GET /api/chats/:id',
      'GET /api/chats/:id/artifacts',
      'GET /api/chats/:id/artifacts/:artifactId',
      'GET /api/chats/:id/background-task-stats',
      'GET /api/chats/:id/history',
      'GET /api/chats/:id/watch/:taskId/output',
      'POST /api/chats/:id/goal-draft',
    ]);
  }, 60_000);

  it('an agent that may read the settings is not handed the secrets in them', async () => {
    const patch = (payload: object) =>
      rig.app.inject({ method: 'PATCH', url: '/api/settings', headers: web, payload });
    const env = JSON.stringify({ env: { TOKEN: 'secret-in-env' } });
    expect((await patch({ ...accessBody('always'), claudeSettingsJson: env })).statusCode).toBe(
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

  // Last: these run for real, the other chat's deletion among them.
  it('breaks no route when it is allowed without a card', async () => {
    await setMode('always');
    // The rig's move service is a stub.
    const keys = asked.map(([key]) => key).filter((key) => !key.includes('/server-move'));
    const answers = await Promise.allSettled(keys.map((key) => ask(key)));
    const broken = answers.flatMap((a, i) =>
      a.status === 'fulfilled' && a.value.status === 500 ? [[keys[i], a.value.body]] : [],
    );
    expect(broken).toEqual([]);
    // The rest wait for a computer that is only pretended here.
    const answered = answers.filter((a) => a.status === 'fulfilled').length;
    expect(answered).toBeGreaterThan(keys.length * 0.9);
  }, 120_000);
});
