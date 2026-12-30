// A card from the first try to the use it is given for, through the real server: the agent asks over its
// host's link, a person answers on their app's own socket, and the host asks again.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { SurfaceKind } from '@patch/auth';
import { SENSITIVE_ACTIONS_PROTOCOL, WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { accountDirOf } from '../../src/account-data.js';
import { callerRig } from '../helpers/caller-rig.js';

type Rig = Awaited<ReturnType<typeof callerRig>>;
type Headers = { authorization: string };

const AGENT = 'chat-a';
const SETTING = { sensitiveActions: 'ask' };
const RENAME = { hostId: 'host-b', hostName: 'Attic' };

describe('a sensitive action, asked about and answered', () => {
  let rig: Rig;
  let web: Headers;
  let hostA: Headers;
  let hostB: Headers;

  beforeAll(async () => {
    rig = await callerRig();
    rig.hostLink.protocol = SENSITIVE_ACTIONS_PROTOCOL;
    hostA = await rig.host('host-a');
    hostB = await rig.host('host-b');
    for (const id of ['host-a', 'host-b']) rig.hostLink.addOnlineHost(id);
    web = await rig.surface('web');
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
    for (const [chatId, hostId] of [
      [AGENT, 'host-a'],
      ['chat-b', 'host-b'],
    ] as const) {
      await rig.hostLink.emit(
        { type: 'chat.spawned', hostId, chatId, folder: '/work' } as WireEvent,
        hostId,
      );
    }
  });
  afterAll(() => rig.close());
  beforeEach(async () => {
    expect((await call(web, 'PATCH', '/api/settings', SETTING)).statusCode).toBe(200);
  });

  const call = (headers: Headers, method: string, url: string, payload?: object) =>
    rig.app.inject({ method: method as 'GET', url, headers, ...(payload ? { payload } : {}) });

  const rename = (approvalId?: string, body: object = RENAME) =>
    rig.bridge(
      'host-a',
      'POST',
      '/api/hosts/rename',
      body,
      AGENT,
      approvalId ? { approvalId } : {},
    );

  /** The approval the first try is answered with. */
  const cardFor = async (body?: object): Promise<string> => {
    const { status, body: refusal } = await rename(undefined, body);
    expect(status, JSON.stringify(refusal)).toBe(403);
    expect(refusal).toMatchObject({ error: 'approval_required', card: { canAlways: true } });
    return (refusal as { approvalId: string }).approvalId;
  };

  /** Signs an app in on a socket of its own and answers a card there. */
  const answerFrom = async (
    kind: SurfaceKind,
    requestId: string,
    decision: 'approve' | 'deny' | 'approve_with_session_allow',
  ) => {
    const { authorization } = await rig.surface(kind);
    const { port } = rig.app.server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const seen: { type: string }[] = [];
    ws.on('message', (d) => seen.push(JSON.parse(d.toString()) as { type: string }));
    await new Promise<void>((r) => ws.once('open', () => r()));
    ws.send(
      JSON.stringify({
        type: 'hello',
        clientType: 'surface-mobile',
        clientVersion: '0',
        auth: authorization.slice('Bearer '.length),
        protocol: WIRE_PROTOCOL_VERSION,
        deviceId: `d-${kind}`,
        deviceName: kind,
      }),
    );
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    ws.send(
      JSON.stringify({
        type: 'chat.permission_response',
        chatId: AGENT,
        requestId,
        approve: decision !== 'deny',
        decision,
      }),
    );
    return { seen, close: () => ws.close(), closed: () => ws.readyState === WebSocket.CLOSED };
  };

  const relayed = (requestId: string) =>
    rig.hostLink.sent.some(
      ({ event }) => event.type === 'chat.permission_response' && event.requestId === requestId,
    );
  const approvals = () => join(accountDirOf(rig.dataDir)!, 'approvals');
  const stateOnDisk = (id: string): string =>
    JSON.parse(readFileSync(join(approvals(), `${id}.json`), 'utf8')).state;

  it('that lasts is good again and again, until the chat is archived', async () => {
    const check = async (chatId = AGENT, approvalId?: string) =>
      (
        await call(hostA, 'POST', '/api/permissions/check', {
          chatId,
          uses: [
            {
              action: 'computer.browser-site',
              subject: { computer: 'host-a', site: 'https://a.example', turn: 't1' },
            },
          ],
          digest: 'a'.repeat(64),
          restricted: true,
          ...(approvalId ? { approvalId } : {}),
        })
      ).json() as { ok?: true; error?: string; approvalId: string };
    const { approvalId } = await check();
    const phone = await answerFrom('mobile', approvalId, 'approve');
    await vi.waitFor(() => expect(relayed(approvalId)).toBe(true));
    phone.close();
    expect(await check(AGENT, approvalId)).toEqual({ ok: true });
    expect(await check()).toEqual({ ok: true });
    const archive = (archived: boolean) =>
      rig.hostLink.emit(
        {
          type: 'chat.state',
          chatId: AGENT,
          status: archived ? 'archived' : 'active',
          lastUpdated: Date.now(),
        } as WireEvent,
        'host-a',
      );
    await archive(true);
    await archive(false);
    expect(await check()).toMatchObject({ error: 'approval_required' });
  });

  it('runs once, for exactly what was approved, recorded before the host hears of it', async () => {
    const id = await cardFor();
    let whenRelayed: string | undefined;
    const send = rig.hostLink.send.bind(rig.hostLink);
    const spy = vi.spyOn(rig.hostLink, 'send').mockImplementation((surfaceId, event) => {
      if (event.type === 'chat.permission_response') whenRelayed = stateOnDisk(id);
      return send(surfaceId, event);
    });
    const phone = await answerFrom('mobile', id, 'approve');
    await vi.waitFor(() => expect(relayed(id)).toBe(true));
    spy.mockRestore();
    phone.close();
    expect(whenRelayed).toBe('approved');

    const other = await rename(id, { hostId: 'host-b', hostName: 'Cellar' });
    expect(other.body).toMatchObject({ error: 'approval_not_given' });
    expect((await rename(id)).status).toBe(200);
    expect(rig.registry.hostName('host-b')).toBe('Attic');
    expect((await rename(id)).body).toMatchObject({ error: 'approval_used' });
  });

  it('lets an agent do what a person does in their app, once each, as an agent', async () => {
    const asked = await rig.app.inject({
      method: 'POST',
      url: '/api/auth/signin/request',
      payload: { clientType: 'surface-web', deviceId: 'device-n', label: 'Chrome' },
    });
    const { id: signIn } = asked.json() as { id: string };
    const file = vi.spyOn(rig.issueFiler, 'fileManual').mockResolvedValue('https://a.example/1');
    const report = { title: 'Send is dead', description: 'It does nothing' };
    const allowed = async (method: string, path: string, body?: object) => {
      const send = (asking = {}) => rig.bridge('host-a', method, path, body, AGENT, asking);
      const { approvalId } = (await send()).body as { approvalId: string };
      const phone = await answerFrom('mobile', approvalId, 'approve');
      await vi.waitFor(() => expect(relayed(approvalId)).toBe(true));
      phone.close();
      const done = await send({ approvalId });
      expect(done.status, `${path}: ${JSON.stringify(done.body)}`).toBe(200);
      expect((await send({ approvalId })).body).toMatchObject({ error: 'approval_used' });
      return done.body;
    };
    expect(await allowed('GET', '/api/auth/signin/pending')).toMatchObject({
      requests: [{ id: signIn, label: 'Web app: Chrome' }],
    });
    await allowed('POST', `/api/auth/signin/${signIn}/deny`, {});
    const left = await call(web, 'GET', '/api/auth/signin/pending');
    expect(left.json()).toEqual({ requests: [] });
    expect(await allowed('PUT', '/api/issue-reporting', { enabled: true })).toMatchObject({
      enabled: true,
    });
    await allowed('PUT', '/api/issue-reporting', { enabled: false });
    await allowed('POST', '/api/issue-reports', report);
    expect((await call(web, 'POST', '/api/issue-reports', report)).statusCode).toBe(200);
    expect(file.mock.calls.map(([sent]) => [sent.message, sent.byAgent])).toEqual([
      ['Send is dead', true],
      ['Send is dead', false],
    ]);
    file.mockRestore();
  });

  it("for a webhook's settings holds for that check and that secret only, and shows no secret", async () => {
    const check = { type: 'token', from: { in: 'header', name: 'x' } };
    const made = await call(web, 'POST', '/api/jobs', {
      name: 'hook',
      trigger: { type: 'webhook', check, secret: 'first' },
      action: { type: 'spawn', hostId: 'host-a', folder: '/work', prompt: 'go' },
    });
    expect(made.statusCode, made.body).toBe(201);
    const { address } = (made.json() as { trigger: { address: string } }).trigger;
    const change = (body: object, approvalId?: string) =>
      rig.bridge(
        'host-a',
        'PATCH',
        `/api/addresses/${address}`,
        body,
        AGENT,
        approvalId ? { approvalId } : {},
      );
    const wanted = { check, secret: 'shown-to-nobody' };
    const asked = await change(wanted);
    expect(asked.body).toMatchObject({ error: 'approval_required' });
    expect(JSON.stringify(asked.body)).not.toContain(wanted.secret);
    const id = (asked.body as { approvalId: string }).approvalId;
    const phone = await answerFrom('mobile', id, 'approve');
    await vi.waitFor(() => expect(relayed(id)).toBe(true));
    phone.close();
    for (const swapped of [
      { ...wanted, secret: 'swapped' },
      { ...wanted, check: { type: 'token', from: { in: 'header', name: 'y' } } },
    ]) {
      expect((await change(swapped, id)).body).toMatchObject({ error: 'approval_not_given' });
    }
    const res = await change(wanted, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  describe('leaves the agent an agent, and no app', () => {
    const PHONE = 'srf-mobile';
    /** Asks for `path` as the agent, with the person's answer where the setting asks them for one. */
    const asks = async (mode: 'ask' | 'always', method: string, path: string, body?: object) => {
      const set = await call(web, 'PATCH', '/api/settings', { sensitiveActions: mode });
      expect(set.statusCode).toBe(200);
      const first = await rig.bridge('host-a', method, path, body, AGENT);
      if (mode === 'always') return first;
      expect(first.body).toMatchObject({ error: 'approval_required' });
      const { approvalId } = first.body as { approvalId: string };
      const phone = await answerFrom('mobile', approvalId, 'approve');
      await vi.waitFor(() => expect(relayed(approvalId)).toBe(true));
      const res = await rig.bridge('host-a', method, path, body, AGENT, { approvalId });
      phone.close();
      return res;
    };

    it.each(['always', 'ask'] as const)('%s: is told what its host is', async (mode) => {
      const me = await asks(mode, 'GET', '/api/auth/me');
      expect(me.status, JSON.stringify(me.body)).toBe(200);
      const host = await rig.bridge('host-a', 'GET', '/api/auth/me');
      expect(host.body).toMatchObject({ host: { hostId: 'host-a' } });
      expect(me.body).toEqual(host.body);
    });

    it.each(['always', 'ask'] as const)('%s: is no device in the list', async (mode) => {
      await rig.surface('mobile');
      const seen = await asks(mode, 'GET', '/api/settings');
      expect(seen.status).toBe(200);
      const { devices } = seen.body as { devices: { surfaceId: string; isCurrent: boolean }[] };
      expect(devices.map((d) => d.surfaceId)).toContain(PHONE);
      expect(devices.filter((d) => d.isCurrent)).toEqual([]);
    });

    it.each(['always', 'ask'] as const)(
      '%s: a chat it marks read is news to every app',
      async (mode) => {
        const sent = vi.spyOn(rig.readMarks, 'markRead');
        const res = await asks(mode, 'POST', '/api/chats/read', { target: { ids: ['chat-b'] } });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(sent.mock.lastCall?.[1]).toBe('host-a');
        sent.mockRestore();
      },
    );

    it.each(['always', 'ask'] as const)(
      '%s: does nothing a device does as itself',
      async (mode) => {
        await rig.surface('mobile');
        const token = {
          accountId: rig.registry.getAccount()!.accountId,
          token: 'ExponentPushToken[a]',
        };
        rig.registry.registerPushToken({ surfaceId: PHONE, ...token, registeredAt: 1 });
        expect(
          (await call(web, 'PATCH', '/api/settings', { sensitiveActions: mode })).statusCode,
        ).toBe(200);
        for (const [method, path, body] of [
          ['POST', '/api/auth/push/register', { token: 'ExponentPushToken[b]' }],
          ['DELETE', '/api/auth/push/register', undefined],
          ['POST', '/api/voice/token', { chatId: AGENT, role: 'voice-note' }],
          ['POST', '/api/voice/direct/start', { chatId: AGENT, callId: 'c' }],
          ['POST', '/api/calls/command', { requestId: 'r', op: 'start', chatId: 'chat-b' }],
          ['POST', '/api/calls/command', { requestId: 'r', op: 'move', callId: 'c' }],
        ] as const) {
          const res = await rig.bridge('host-a', method, path, body, AGENT);
          expect(res.body, `${method} ${path}`).toMatchObject({ error: 'never_for_agents' });
        }
        expect(rig.registry.listPushTokens(token.accountId)).toEqual([token.token]);
      },
    );
  });

  it('is not run on the word of the host', async () => {
    const id = await cardFor();
    await rig.hostLink.emit(
      { type: 'chat.permission_response', chatId: AGENT, requestId: id, approve: true } as never,
      'host-a',
    );
    expect((await rename(id)).body).toMatchObject({ error: 'approval_not_given' });
    expect(
      (await call(hostA, 'POST', '/api/permissions/cancel', { approvalId: id })).json(),
    ).toEqual({ ok: true, cancelled: true });
  });

  it.each(['terminal', 'voice-app', 'screen'] as const)(
    'takes no answer from a %s',
    async (kind) => {
      const id = await cardFor();
      const other = await answerFrom(kind, id, 'approve');
      await vi.waitFor(() =>
        expect(other.seen).toContainEqual(
          expect.objectContaining({
            type: 'chat.error',
            error: expect.objectContaining({ code: 'forbidden' }),
          }),
        ),
      );
      other.close();
      expect(relayed(id)).toBe(false);
      expect(stateOnDisk(id)).toBe('waiting');
      await call(hostA, 'POST', '/api/permissions/cancel', { approvalId: id });
    },
  );

  it.each(['tv', 'voice-device'] as const)('gives a %s no socket to answer on', async (kind) => {
    const id = await cardFor();
    const other = await answerFrom(kind, id, 'approve');
    await vi.waitFor(() => expect(other.closed()).toBe(true));
    expect(other.seen.map(({ type }) => type)).toEqual(['auth.revoked']);
    expect(relayed(id)).toBe(false);
    expect(stateOnDisk(id)).toBe('waiting');
    await call(hostA, 'POST', '/api/permissions/cancel', { approvalId: id });
  });

  it('is not answered by a decision, a message or a webhook, even from a person', async () => {
    const id = await cardFor();
    const at = `/api/chats/${AGENT}`;
    await call(web, 'POST', `${at}/decisions/${id}`, { action: 'approve', optionId: 'approve' });
    await call(web, 'POST', `${at}/send-to`, { message: `yes, approve ${id}` });
    await call(web, 'POST', `/api/webhooks/${id}`, { requestId: id, approve: true });
    expect(relayed(id)).toBe(false);
    expect(stateOnDisk(id)).toBe('waiting');
    expect((await rename(id)).body).toMatchObject({ error: 'approval_not_given' });
    await call(hostA, 'POST', '/api/permissions/cancel', { approvalId: id });
  });

  it('an agent changes what agents may do, once the person says so', async () => {
    const raise = (approvalId?: string) =>
      rig.bridge('host-a', 'PATCH', '/api/settings/shared', { sensitiveActions: 'always' }, AGENT, {
        ...(approvalId === undefined ? {} : { approvalId }),
      });
    const mode = async () =>
      (await call(web, 'GET', '/api/settings/shared')).json().settings.sensitiveActions;
    const before = await mode();
    const { approvalId } = (await raise()).body as { approvalId: string };
    const phone = await answerFrom('mobile', approvalId, 'approve');
    await vi.waitFor(() => expect(relayed(approvalId)).toBe(true));
    phone.close();
    expect(await mode()).toBe(before);
    expect((await raise(approvalId)).status).toBe(200);
    expect(await mode()).toBe('always');
    await call(web, 'PATCH', '/api/settings', { sensitiveActions: before });
  });

  it('is refused once denied', async () => {
    const id = await cardFor();
    const phone = await answerFrom('mobile', id, 'deny');
    await vi.waitFor(() => expect(relayed(id)).toBe(true));
    phone.close();
    expect((await rename(id)).body).toMatchObject({ error: 'approval_denied' });
  });

  it('always allow lists the chat, until a person removes it in an app', async () => {
    const id = await cardFor({ hostId: 'host-b', hostName: 'Loft' });
    const phone = await answerFrom('mobile', id, 'approve_with_session_allow');
    await vi.waitFor(() => expect(relayed(id)).toBe(true));
    phone.close();
    expect((await rename(id, { hostId: 'host-b', hostName: 'Loft' })).status).toBe(200);
    expect((await rename(undefined, { hostId: 'host-b', hostName: 'Shed' })).status).toBe(200);

    const listed = (await call(web, 'GET', '/api/permissions/allowances')).json();
    expect(listed.allowances).toEqual([
      expect.objectContaining({ chatId: AGENT, areas: [expect.any(String)] }),
    ]);
    const one = `/api/permissions/allowances/${AGENT}/${listed.allowances[0].areas[0]}`;
    for (const kind of ['terminal', 'voice-app', 'screen', 'tv', 'voice-device'] as const) {
      expect((await call(await rig.surface(kind), 'DELETE', one)).statusCode, kind).toBe(403);
    }
    const asked = await rig.bridge('host-a', 'DELETE', one, undefined, AGENT);
    expect(asked.body).toMatchObject({ error: 'approval_required' });
    const { approvalId } = asked.body as { approvalId: string };
    await call(hostA, 'POST', '/api/permissions/cancel', { approvalId });
    expect((await call(web, 'DELETE', one)).statusCode).toBe(200);
    expect((await call(web, 'DELETE', one)).statusCode).toBe(404);
    const again = await cardFor({ hostId: 'host-b', hostName: 'Barn' });
    await call(hostA, 'POST', '/api/permissions/cancel', { approvalId: again });
  });

  describe('the check a host makes itself', () => {
    const digest = 'a'.repeat(64);
    const uses = [{ action: 'account.server', subject: { change: 'Restart it' } }];
    const check = (headers: Headers, over: object = {}) =>
      call(headers, 'POST', '/api/permissions/check', { chatId: AGENT, uses, digest, ...over });

    it('answers with a card, and with yes once a person gave it', async () => {
      const asked = await check(hostA);
      expect(asked.statusCode, asked.body).toBe(403);
      const id = asked.json().approvalId as string;
      const phone = await answerFrom('mobile', id, 'approve');
      await vi.waitFor(() => expect(relayed(id)).toBe(true));
      phone.close();
      const changed = await check(hostA, { approvalId: id, digest: 'b'.repeat(64) });
      expect(changed.json()).toMatchObject({ error: 'approval_not_given' });
      expect((await check(hostA, { approvalId: id })).json()).toEqual({ ok: true });
    });

    it('is only for a host, about a chat of its own', async () => {
      expect((await check(web)).statusCode).toBe(403);
      const forged = await check(hostB);
      expect(forged.statusCode).toBe(403);
      expect(forged.json()).toMatchObject({ error: 'never_for_agents' });
      expect((await check(hostA, { digest: 'short' })).statusCode).toBe(400);
      const nothing = await check(hostA, { uses: [{ action: 'account.server', subject: {} }] });
      expect(nothing.statusCode, nothing.body).toBe(400);
    });

    it('a cancelled card is gone, and only its own host cancels it', async () => {
      const id = (await check(hostA)).json().approvalId as string;
      const cancel = (headers: Headers) =>
        call(headers, 'POST', '/api/permissions/cancel', { approvalId: id });
      expect((await cancel(web)).statusCode).toBe(403);
      expect((await cancel(hostB)).json()).toEqual({ ok: true, cancelled: false });
      expect(existsSync(join(approvals(), `${id}.json`))).toBe(true);
      expect((await cancel(hostA)).json()).toEqual({ ok: true, cancelled: true });
      expect(readdirSync(approvals())).not.toContain(`${id}.json`);
      expect((await check(hostA, { approvalId: id })).json()).toMatchObject({
        error: 'approval_not_given',
      });
    });
  });
});
