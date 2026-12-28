// Webhook groups, the request log, secret rotation, subscriptions, chat access
// and the chat's webhook tools (spec/08), through the real server: REST for the
// user, the host-link bridge for a chat.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { needsPerson, type WireEvent } from '@patch/wire';
import { DEFAULT_FIRE_BUDGET } from '@patch/wire/jobs';
import type { WebhookRequestPage } from '@patch/wire/jobs';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import type { JobStore } from '../src/jobs/store.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { chatRow } from './helpers/roster-rows.js';

const ACTION = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' } as const;
const JSON_HEADERS = { 'content-type': 'application/json' };

describe('webhook groups, log, rotation, subscriptions and access', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-webhook-groups-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(21));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-t',
      surfaceKind: 'web',
      label: 'cli',
      issuedAt: 1,
    });
    // The surfaces `signedIn` signs as: a credential counts only for one on record.
    for (const surfaceKind of ['web', 'terminal'] as const) {
      const surfaceId = `srf-${surfaceKind}`;
      registry.upsertSurface({ surfaceId, surfaceKind, label: surfaceKind, issuedAt: 1 });
    }
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-t',
      surfaceKind: 'web',
      label: 'cli',
    });
    const link = new InProcessHostLink();
    const made = await buildAll({ logger: false, registry, hostLink: link });
    // The job store the app was built with, which is the file-backed one.
    const built = made as typeof made & { jobs: JobStore };
    const auth = { authorization: `Bearer ${jwt}` };
    const api = async <T = any>(
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      url: string,
      payload?: unknown,
    ): Promise<{ status: number; body: T }> => {
      const res = await built.app.inject({
        method,
        url,
        headers: auth,
        ...(payload !== undefined ? { payload: payload as object } : {}),
      });
      return { status: res.statusCode, body: res.json() as T };
    };
    const send = (url: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
      built.app.inject({
        method: 'POST',
        url,
        headers,
        payload: typeof body === 'string' ? body : JSON.stringify(body),
      });
    let n = 0;
    /** A chat's tool call, as the host relays it. */
    const rpc = async (chatId: string, op: string, body: unknown = {}, fromHostId = 'd1') => {
      const requestId = `rq-${++n}`;
      await link.emit(
        { type: 'patch.webhooks.request', requestId, chatId, op, body } as WireEvent,
        fromHostId,
      );
      for (let i = 0; i < 200; i++) {
        const r = link.sent.find(
          (s) => s.event.type === 'patch.webhooks.response' && s.event.requestId === requestId,
        );
        if (r && r.event.type === 'patch.webhooks.response') return r.event;
        await new Promise((res) => setTimeout(res, 5));
      }
      throw new Error(`no reply to ${op}`);
    };
    for (const chatId of ['c1', 'c2']) {
      // Only the host matters here: it is where a notice to the chat is sent.
      await made.store.roster.upsert(chatRow(chatId, { hostId: 'd1', folder: '/x' }));
    }
    /** What the server has told a chat on its own account, in order. */
    const notices = (chatId: string): string[] =>
      link.sent.flatMap((s) =>
        s.event.type === 'chat.input' &&
        s.event.chatId === chatId &&
        s.event.localId.startsWith('webhook-note-')
          ? [s.event.message]
          : [],
      );
    const spawns = () => link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    const makeAddress = async (name: string, groups?: string[]) => {
      const r = await api('POST', '/api/addresses', {
        name,
        bearer: true,
        ...(groups ? { groups } : {}),
      });
      expect(r.status).toBe(200);
      return r.body as { address: { id: string; groups?: string[] }; secret: string };
    };
    const bearer = (secret: string) => ({ ...JSON_HEADERS, authorization: `Bearer ${secret}` });
    return { built, link, api, send, rpc, spawns, makeAddress, bearer, notices };
  }

  it('ends a subscription that passes the fire budget, and tells its chat once', async () => {
    const { built, link, api, send, makeAddress, bearer } = await setup();
    try {
      const { address, secret } = await makeAddress('Flood');
      await api('PUT', '/api/webhook-access', { mode: 'any', chatIds: [] });
      const sub = built.jobs.subscribe(
        'c1',
        { type: 'webhook', address: address.id },
        { filter: null, line: 'Parcels' },
      );
      const inputs = () =>
        link.sent.flatMap((s) =>
          s.event.type === 'chat.input' && s.event.localId.startsWith(`sub-${sub.id}-`)
            ? [s.event]
            : [],
        );
      // Filled directly: the ingress limit would refuse 120 requests from one caller in a minute.
      for (let i = 0; i < DEFAULT_FIRE_BUDGET; i++) built.jobs.subscriptions.spend(sub.id);
      const over = await send(`/api/webhooks/${address.id}`, { n: 1 }, bearer(secret));
      expect(over.json()).toMatchObject({ status: 'budget-reached' });
      expect(built.jobs.subscriptions.get(sub.id)).toBeUndefined();
      await send(`/api/webhooks/${address.id}`, { n: 2 }, bearer(secret));
      expect(inputs()).toHaveLength(1);
      expect(inputs()[0]?.message).toContain('fire budget reached');
      expect(inputs()[0]).not.toHaveProperty('source');
    } finally {
      await built.app.close();
    }
  });

  describe('re-arming a handshake', () => {
    const notion = { type: 'saveSecret', field: 'verification_token' } as const;
    const check = { type: 'token', from: { in: 'header', name: 'x-k' } } as const;
    /** A credential for a surface of this kind, signed as `setup` signs its own. */
    const signedIn = async (surfaceKind: 'web' | 'terminal') => ({
      authorization: `Bearer ${await mintSurfaceCredential({
        userPrivateKey: generateUserKeypair(() => new Uint8Array(32).fill(21)).privateKey,
        surfaceId: `srf-${surfaceKind}`,
        surfaceKind,
        label: surfaceKind,
      })}`,
    });

    it('is a person’s in the app: a terminal, a caller with no credential and a chat’s tools are refused', async () => {
      const { built, api, rpc, send } = await setup();
      try {
        const made = await api('POST', '/api/addresses', {
          name: 'Notion',
          check,
          handshake: notion,
        });
        const { id } = made.body.address;
        const url = `/api/addresses/${id}/arm-handshake`;
        const offer = { verification_token: 'first' };
        expect((await send(`/api/webhooks/${id}`, offer)).json()).toEqual({ status: 'handshake' });

        const terminal = await built.app.inject({
          method: 'POST',
          url,
          headers: await signedIn('terminal'),
        });
        expect(terminal.statusCode).toBe(403);
        expect(terminal.json()).toEqual({
          error: 'needs_person',
          message: expect.stringContaining('needs a person on a surface'),
        });
        expect((await built.app.inject({ method: 'POST', url })).statusCode).toBe(401);
        // A chat's tools have no such operation: the request is not one the server answers as done.
        const tool = await rpc('c1', 'arm_handshake', { webhook: 'Notion' }).catch(() => null);
        expect(tool?.ok ?? false).toBe(false);
        expect(built.jobs.getAddress(id)?.secret).toBe('first');

        const web = await built.app.inject({ method: 'POST', url, headers: await signedIn('web') });
        expect(web.statusCode).toBe(200);
        expect(web.json()).not.toHaveProperty('secret');
        expect(web.json().handshakeUntil).toBeGreaterThan(Date.now());
        const again = { verification_token: 'second' };
        expect((await send(`/api/webhooks/${id}`, again)).json()).toEqual({ status: 'handshake' });
        expect(built.jobs.getAddress(id)?.secret).toBe('second');
      } finally {
        await built.app.close();
      }
    });

    it('shows a terminal no existing secret', async () => {
      const { built, makeAddress } = await setup();
      try {
        const { address, secret } = await makeAddress('Phone');
        const headers = await signedIn('terminal');
        for (const url of ['/api/addresses', `/api/addresses/${address.id}`]) {
          const res = await built.app.inject({ method: 'GET', url, headers });
          expect(res.statusCode).toBe(200);
          expect(res.body).not.toContain(secret);
        }
      } finally {
        await built.app.close();
      }
    });

    it('keeps the handed-over secret and a valid signature from a terminal, on read', async () => {
      const { built, api, send } = await setup();
      try {
        const made = await api('POST', '/api/addresses', {
          name: 'Notion',
          check,
          handshake: notion,
        });
        const { id } = made.body.address;
        const job = built.jobs.create({
          name: 'on notion',
          trigger: { type: 'webhook', address: id },
          action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
        });
        await send(`/api/webhooks/${id}`, { verification_token: 'first-secret' });
        await send(`/api/webhooks/${id}`, { note: 'first-secret' });
        const read = async (kind: 'web' | 'terminal') => {
          const headers = await signedIn(kind);
          const get = (url: string) => built.app.inject({ method: 'GET', url, headers });
          return (
            (await get(`/api/jobs/${job.id}/webhooks`)).body +
            (await get(`/api/addresses/${id}/requests`)).body
          );
        };
        expect(await read('web')).toContain('first-secret');
        expect(await read('terminal')).not.toContain('first-secret');
      } finally {
        await built.app.close();
      }
    });

    it('takes full access from the jobs it reaches when a handshake sets the secret', async () => {
      const { built, api, send } = await setup();
      try {
        const made = await api('POST', '/api/addresses', {
          name: 'Notion',
          check,
          handshake: notion,
        });
        const { id } = made.body.address;
        const job = built.jobs.create({
          name: 'on notion',
          trigger: { type: 'webhook', address: id },
          action: ACTION,
        });
        built.jobs.setOutsideAccess(job.id, 'granted');
        // Anyone who knows the URL can be first in the window.
        const offer = await send(`/api/webhooks/${id}`, { verification_token: 'theirs' });
        expect(offer.json()).toEqual({ status: 'handshake' });
        expect(built.jobs.getAddress(id)?.secret).toBe('theirs');
        expect(built.jobs.get(job.id)?.outsideAccess).toBeUndefined();
      } finally {
        await built.app.close();
      }
    });

    it('lets no terminal allow a chat, by the access list or by its Allow card', async () => {
      const { built, api, rpc, makeAddress } = await setup();
      try {
        await makeAddress('Phone');
        const asked = await rpc('c1', 'subscribe', {
          webhook: 'Phone',
          filter: 'true',
          description: 'Mine',
        });
        const { id } = (asked.result as { subscription: { id: string } }).subscription;
        const headers = await signedIn('terminal');
        const list = await built.app.inject({
          method: 'PUT',
          url: '/api/webhook-access',
          headers,
          payload: { mode: 'any', chatIds: [] },
        });
        expect(list.statusCode).toBe(403);
        expect(list.json()).toEqual(needsPerson('PUT /api/webhook-access'));
        const allow = await built.app.inject({
          method: 'POST',
          url: `/api/webhook-subscriptions/${id}/allow`,
          headers,
        });
        expect(allow.statusCode).toBe(403);
        expect(allow.json()).toEqual(needsPerson('POST /api/webhook-subscriptions/:jobId/allow'));
        expect((await api('GET', '/api/webhook-access')).body).toEqual({
          mode: 'list',
          chatIds: [],
        });
        expect((await api('GET', `/api/webhook-subscriptions/${id}`)).body.state).toBe('pending');
      } finally {
        await built.app.close();
      }
    });

    it('answers 400 for an address with no handshake to re-arm, and 404 for none', async () => {
      const { built, makeAddress } = await setup();
      try {
        const { address } = await makeAddress('Phone');
        const headers = await signedIn('web');
        const arm = (id: string) =>
          built.app.inject({ method: 'POST', url: `/api/addresses/${id}/arm-handshake`, headers });
        expect((await arm(address.id)).statusCode).toBe(400);
        expect((await arm('a_missing')).statusCode).toBe(404);
      } finally {
        await built.app.close();
      }
    });

    it('is described with the address: whether a copy is told from a new delivery, and the open window', async () => {
      const { built, api, rpc } = await setup();
      try {
        await api('POST', '/api/addresses', { name: 'Notion', check, handshake: notion });
        await api('POST', '/api/addresses', { name: 'Slack', preset: 'slack' });
        const notionInfo = (await rpc('c1', 'get', { webhook: 'Notion' })).result as {
          replay: string;
          handshakeUntil: string;
        };
        expect(notionInfo.replay).toBe('undetectable');
        expect(Date.parse(notionInfo.handshakeUntil)).toBeGreaterThan(Date.now());
        const slackInfo = (await rpc('c1', 'get', { webhook: 'Slack' })).result as {
          replay: string;
        };
        expect(slackInfo.replay).toBe('remembered');
        expect(slackInfo).not.toHaveProperty('handshakeUntil');
      } finally {
        await built.app.close();
      }
    });
  });

  describe('addresses made on their own', () => {
    it('are created with a generated secret, take requests with no job, and survive their jobs', async () => {
      const { built, api, send, makeAddress, bearer } = await setup();
      try {
        const { address, secret } = await makeAddress('Phone');
        expect(secret).toMatch(/^[0-9a-f]{48}$/);
        const listed = (await api('GET', '/api/addresses')).body.addresses;
        expect(listed.find((a: { id: string }) => a.id === address.id)).toMatchObject({
          standalone: true,
          jobCount: 0,
        });
        // No enabled listener: checked, logged, answered 200 with no results (not 503).
        const res = await send(`/api/webhooks/${address.id}`, { hi: 1 }, bearer(secret));
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ results: [] });
        expect((await send(`/api/webhooks/${address.id}`, {}, bearer('wrong'))).statusCode).toBe(
          401,
        );
        // A job comes and goes; the address stays.
        const job = built.jobs.create({
          name: 'listener',
          trigger: { type: 'webhook', address: address.id },
          action: ACTION,
        });
        built.jobs.delete(job.id);
        expect(built.jobs.getAddress(address.id)).not.toBeNull();
        // The log has both requests, the rejected one with its reason.
        const log = (await api<WebhookRequestPage>('GET', `/api/addresses/${address.id}/requests`))
          .body;
        expect(log.total).toBe(2);
        expect(log.requests.map((r) => r.outcome)).toEqual(['rejected', 'accepted']);
        expect(log.requests[0]?.rejected?.code).toBe('mismatch');
        expect(log.requests[0]?.headers['authorization']).toBe('••••');
      } finally {
        await built.app.close();
      }
    });

    it('an address a job made for itself still goes with its last job', async () => {
      const { built } = await setup();
      try {
        const job = built.jobs.create({
          name: 'own',
          trigger: { type: 'webhook', check: { type: 'none' } },
          action: ACTION,
        });
        const id = (job.trigger as { address: string }).address;
        built.jobs.delete(job.id);
        expect(built.jobs.getAddress(id)).toBeNull();
      } finally {
        await built.app.close();
      }
    });

    it('delete refuses while an ordinary job listens, and takes subscriptions with it', async () => {
      const { built, api, makeAddress, notices } = await setup();
      try {
        const { address } = await makeAddress('Phone');
        const job = built.jobs.create({
          name: 'ordinary',
          trigger: { type: 'webhook', address: address.id },
          action: ACTION,
        });
        const refused = await api('DELETE', `/api/addresses/${address.id}`);
        expect(refused.status).toBe(400);
        expect(refused.body.error).toMatch(/ordinary/);
        built.jobs.delete(job.id);
        const sub = built.jobs.subscribe(
          'c1',
          { type: 'webhook', address: address.id },
          { filter: null, line: 'watching' },
        );
        const ok = await api('DELETE', `/api/addresses/${address.id}`);
        expect(ok.status).toBe(200);
        expect(ok.body.endedSubscriptions).toEqual([{ id: sub.id, chatId: 'c1' }]);
        await vi.waitFor(() =>
          expect(notices('c1')).toEqual([
            'Your subscription "watching" has ended: the webhook "Phone" was deleted.',
          ]),
        );
        expect(built.jobs.subscriptions.get(sub.id)).toBeUndefined();
        expect(built.jobs.getAddress(address.id)).toBeNull();
        expect((await api('GET', `/api/addresses/${address.id}/requests`)).status).toBe(404);
      } finally {
        await built.app.close();
      }
    });

    it('a subscription on one address is told the sender, and its delivery says who sent it', async () => {
      const { built, link, api, send, makeAddress, bearer } = await setup();
      try {
        await api('PUT', '/api/webhook-access', { mode: 'list', chatIds: ['c1'] });
        const a = await makeAddress('Phone');
        const sub = built.jobs.subscribe(
          'c1',
          { type: 'webhook', address: a.address.id },
          { filter: null, line: 'Delivery updates' },
        );
        const r = await send(
          `/api/webhooks/${a.address.id}`,
          { app: 'Royal Mail' },
          bearer(a.secret),
        );
        expect(r.json().results).toHaveLength(1);
        const input = link.sent
          .map((s) => s.event)
          .find((e) => e.type === 'chat.input' && e.chatId === 'c1');
        expect(input).toBeDefined();
        if (input?.type !== 'chat.input') throw new Error('no delivery');
        expect(input.source).toMatchObject({
          kind: 'job',
          jobId: sub.id,
          name: 'Delivery updates',
          event: { webhook: { id: a.address.id, name: 'Phone' } },
        });
        expect(input.message).toBe('Delivery updates');
      } finally {
        await built.app.close();
      }
    });

    it('a preset sets the check; a body with none or two of preset, bearer and check is refused', async () => {
      const { built, api } = await setup();
      try {
        const gh = await api('POST', '/api/addresses', { name: 'Repo', preset: 'github' });
        expect(gh.body.address.check.type).toBe('signature');
        expect(gh.body.address.preset).toBe('github');
        expect((await api('POST', '/api/addresses', { name: 'x' })).status).toBe(400);
        expect(
          (await api('POST', '/api/addresses', { name: 'x', bearer: true, preset: 'github' }))
            .status,
        ).toBe(400);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('groups', () => {
    it('fan out: a group listener sees every address in it, with `webhook` beside the payload', async () => {
      const { built, api, send, spawns, makeAddress, bearer } = await setup();
      try {
        const g = (await api('POST', '/api/webhook-groups', { name: 'Messages' })).body;
        const a = await makeAddress('Phone', [g.id]);
        const b = await makeAddress('Tablet', [g.id]);
        const c = await makeAddress('Elsewhere');
        // One job on the group, one on the address alone.
        const onGroup = built.jobs.create({
          name: 'all',
          trigger: { type: 'webhook', group: g.id },
          action: ACTION,
          filter: "webhook.name = 'Phone'",
        });
        built.jobs.create({
          name: 'just a',
          trigger: { type: 'webhook', address: a.address.id },
          action: ACTION,
        });
        const ra = await send(`/api/webhooks/${a.address.id}`, { n: 1 }, bearer(a.secret));
        expect(ra.json().results).toHaveLength(2);
        expect(ra.json().results.map((r: { jobId: string }) => r.jobId)).toContain(onGroup.id);
        const rb = await send(`/api/webhooks/${b.address.id}`, { n: 2 }, bearer(b.secret));
        // The group job's filter reads the sender's name: Tablet is turned away, and no other job is on b.
        expect(rb.json().results).toEqual([{ jobId: onGroup.id, status: 'filter-rejected' }]);
        const rc = await send(`/api/webhooks/${c.address.id}`, {}, bearer(c.secret));
        expect(rc.json()).toEqual({ results: [] });
        const events = spawns().map(
          (s) => (s.event as { source?: { event?: Record<string, unknown> } }).source?.event ?? {},
        );
        expect(events).toHaveLength(2);
        expect(events.find((e) => 'webhook' in e)).toMatchObject({
          webhook: { id: a.address.id, name: 'Phone' },
        });
        // The job on the address alone is unchanged: its event has no `webhook`.
        expect(events.filter((e) => !('webhook' in e))).toHaveLength(1);
        // The log says who each request reached.
        const log = (await api<WebhookRequestPage>('GET', `/api/webhook-groups/${g.id}/requests`))
          .body;
        expect(log.total).toBe(2);
        const phone = log.requests.find((r) => r.addressName === 'Phone');
        expect(phone?.reached.map((r) => r.name).sort()).toEqual(['all', 'just a']);
        expect(log.requests.find((r) => r.addressName === 'Tablet')?.reached).toEqual([]);
      } finally {
        await built.app.close();
      }
    });

    it('membership: an address may be in several groups; add and remove; deleting a group ends its jobs', async () => {
      const { built, api, makeAddress } = await setup();
      try {
        const g1 = (await api('POST', '/api/webhook-groups', { name: 'Personal' })).body;
        const g2 = (await api('POST', '/api/webhook-groups', { name: 'All' })).body;
        const a = await makeAddress('Phone', [g1.id, g2.id]);
        expect(built.jobs.getAddress(a.address.id)?.groups).toEqual([g1.id, g2.id]);
        expect((await api('POST', '/api/webhook-groups', { name: 'personal' })).status).toBe(400);
        const removed = await api('POST', `/api/webhook-groups/${g1.id}/addresses/remove`, {
          addresses: [a.address.id],
        });
        expect(removed.body.addresses).toEqual([]);
        await api('POST', `/api/webhook-groups/${g1.id}/addresses`, { addresses: [a.address.id] });
        expect(
          (await api('PUT', `/api/addresses/${a.address.id}/groups`, { groups: [g2.id] })).body
            .groups,
        ).toEqual([g2.id]);
        expect(
          (await api('PATCH', `/api/webhook-groups/${g2.id}`, { name: 'Everything' })).body.name,
        ).toBe('Everything');
        const job = built.jobs.create({
          name: 'on g2',
          trigger: { type: 'webhook', group: g2.id },
          action: ACTION,
        });
        const sub = built.jobs.subscribe(
          'c1',
          { type: 'webhook', group: g2.id },
          { filter: null, line: 'sub on g2' },
        );
        const del = await api('DELETE', `/api/webhook-groups/${g2.id}`);
        expect(del.body.endedSubscriptions).toEqual([{ id: sub.id, chatId: 'c1' }]);
        expect(built.jobs.get(job.id)).toBeNull();
        expect(built.jobs.subscriptions.get(sub.id)).toBeUndefined();
        // The address stays, and no longer lists the group.
        expect(built.jobs.getAddress(a.address.id)?.groups).toBeUndefined();
        expect(
          (await api('GET', '/api/webhook-groups')).body.groups.map((g: { id: string }) => g.id),
        ).toEqual([g1.id]);
      } finally {
        await built.app.close();
      }
    });

    it('persists groups across a restart and refuses a trigger naming both or neither', async () => {
      const { built, api } = await setup();
      try {
        const g = (await api('POST', '/api/webhook-groups', { name: 'Kept' })).body;
        expect(
          JSON.parse(readFileSync(join(dir, 'webhook-groups.json'), 'utf8')).groups[0].id,
        ).toBe(g.id);
        expect(() =>
          built.jobs.create({
            name: 'x',
            trigger: { type: 'webhook', group: 'g_nope' },
            action: ACTION,
          }),
        ).toThrow(/group not found/);
        const both = await api('POST', '/api/jobs', {
          name: 'x',
          trigger: { type: 'webhook', group: g.id, address: 'a' },
          action: ACTION,
        });
        expect(both.status).toBe(400);
        const neither = await api('POST', '/api/jobs', {
          name: 'x',
          trigger: { type: 'webhook' },
          action: ACTION,
        });
        expect(neither.status).toBe(400);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('request log', () => {
    it('reads newest first with total, pages by cursor, last, since and filter; lists cut bodies', async () => {
      const { built, api, send, makeAddress, bearer } = await setup();
      try {
        const { address, secret } = await makeAddress('Phone');
        const t0 = Date.now();
        for (let i = 0; i < 5; i++) {
          await send(
            `/api/webhooks/${address.id}`,
            { n: i, kind: i % 2 ? 'odd' : 'even' },
            bearer(secret),
          );
        }
        const big = 'x'.repeat(5000);
        await send(`/api/webhooks/${address.id}`, { n: 5, big }, bearer(secret));
        const url = `/api/addresses/${address.id}/requests`;
        const all = (await api<WebhookRequestPage>('GET', url)).body;
        expect(all.total).toBe(6);
        expect(all.requests).toHaveLength(6);
        expect(all.requests.map((r) => /"n":(\d)/.exec(r.body)?.[1])).toEqual([
          '5',
          '4',
          '3',
          '2',
          '1',
          '0',
        ]);
        // Lists cut the body to 2 KB; one request by id is whole.
        expect(all.requests[0]?.body.length).toBe(2048);
        expect(all.requests[0]?.bodyTruncated).toBe(true);
        expect(all.requests[0]?.bodyBytes).toBeGreaterThan(5000);
        const full = (await api('GET', `/api/webhook-requests/${all.requests[0]?.id}`)).body;
        expect(JSON.parse(full.body).big).toBe(big);
        expect(full.addressName).toBe('Phone');
        // Pages.
        const p1 = (await api<WebhookRequestPage>('GET', `${url}?limit=4`)).body;
        expect(p1.requests).toHaveLength(4);
        expect(p1.total).toBe(6);
        expect(p1.nextCursor).toBeDefined();
        const p2 = (
          await api<WebhookRequestPage>(
            'GET',
            `${url}?limit=4&cursor=${encodeURIComponent(p1.nextCursor!)}`,
          )
        ).body;
        expect(p2.requests).toHaveLength(2);
        expect(p2.nextCursor).toBeUndefined();
        expect([...p1.requests, ...p2.requests].map((r) => r.id)).toEqual(
          all.requests.map((r) => r.id),
        );
        // Last N replaces limit and cursor.
        const last = (await api<WebhookRequestPage>('GET', `${url}?last=2&limit=5`)).body;
        expect(last.requests.map((r) => r.id)).toEqual(all.requests.slice(0, 2).map((r) => r.id));
        expect(last.total).toBe(6);
        expect(last.nextCursor).toBeUndefined();
        // Filter over { payload, headers, now }.
        const odd = (
          await api<WebhookRequestPage>(
            'GET',
            `${url}?filter=${encodeURIComponent("payload.kind = 'odd'")}`,
          )
        ).body;
        expect(odd.total).toBe(2);
        const hdr = (
          await api<WebhookRequestPage>(
            'GET',
            `${url}?filter=${encodeURIComponent("headers.`content-type` = 'application/json'")}`,
          )
        ).body;
        expect(hdr.total).toBe(6);
        // Since.
        expect(
          (
            await api<WebhookRequestPage>(
              'GET',
              `${url}?since=${new Date(t0 + 60_000).toISOString()}`,
            )
          ).body.total,
        ).toBe(0);
        expect(
          (
            await api<WebhookRequestPage>(
              'GET',
              `${url}?since=${new Date(t0 - 1000).toISOString()}`,
            )
          ).body.total,
        ).toBe(6);
        // Refusals say why.
        expect((await api('GET', `${url}?filter=${encodeURIComponent('(((')}`)).status).toBe(400);
        expect((await api('GET', `${url}?limit=101`)).status).toBe(400);
        expect((await api('GET', `${url}?cursor=junk`)).status).toBe(400);
        expect((await api('GET', '/api/webhook-requests/r_nope')).status).toBe(404);
      } finally {
        await built.app.close();
      }
    });

    it('an unknown address writes nothing', async () => {
      const { built, send } = await setup();
      try {
        expect((await send('/api/webhooks/nobody', {})).statusCode).toBe(404);
        expect(existsSync(join(dir, 'webhook-requests', 'nobody'))).toBe(false);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('secret rotation', () => {
    it('keeps the old secret working for the overlap, then not', async () => {
      const { built, api, send, makeAddress, bearer } = await setup();
      try {
        const { address, secret: oldSecret } = await makeAddress('Phone');
        const r = await api('POST', `/api/addresses/${address.id}/rotate-secret`, {
          keepOldFor: '1h',
        });
        expect(r.status).toBe(200);
        const fresh = r.body.secret as string;
        expect(fresh).not.toBe(oldSecret);
        expect(r.body.address.previousSecret.secret).toBe(oldSecret);
        const url = `/api/webhooks/${address.id}`;
        expect((await send(url, {}, bearer(fresh))).statusCode).toBe(200);
        expect((await send(url, {}, bearer(oldSecret))).statusCode).toBe(200);
        expect((await send(url, {}, bearer('other'))).statusCode).toBe(401);
        const ended = await api('POST', `/api/addresses/${address.id}/end-previous-secret`);
        expect(ended.body.previousSecret).toBeUndefined();
        expect((await send(url, {}, bearer(oldSecret))).statusCode).toBe(401);
        expect((await send(url, {}, bearer(fresh))).statusCode).toBe(200);
        // An overlap that has run out no longer helps.
        const third = (
          await api('POST', `/api/addresses/${address.id}/rotate-secret`, { keepOldFor: '24h' })
        ).body.secret as string;
        built.jobs.rotateSecret(address.id, 'fourth-secret', Date.now() - 1000);
        expect((await send(url, {}, bearer(third))).statusCode).toBe(401);
        expect((await send(url, {}, bearer('fourth-secret'))).statusCode).toBe(200);
        // "none" ends any overlap at once.
        await api('POST', `/api/addresses/${address.id}/rotate-secret`, { keepOldFor: '7d' });
        const last = await api('POST', `/api/addresses/${address.id}/rotate-secret`, {});
        expect(last.body.address.previousSecret).toBeUndefined();
        expect(
          (await api('POST', `/api/addresses/${address.id}/rotate-secret`, { keepOldFor: '3d' }))
            .status,
        ).toBe(400);
      } finally {
        await built.app.close();
      }
    });

    it('a handshake that saves a secret never touches the previous one', async () => {
      const { built } = await setup();
      try {
        const a = built.jobs.createStandaloneAddress({
          id: 'a_notion',
          name: 'Notion',
          check: { type: 'none' },
          secret: 'one',
        });
        built.jobs.rotateSecret(a.id, 'two', Date.now() + 60_000);
        built.jobs.patchAddress(a.id, { secret: 'three' });
        expect(built.jobs.getAddress(a.id)?.previousSecret?.secret).toBe('one');
      } finally {
        await built.app.close();
      }
    });
  });

  describe('chat access and the chat tools', () => {
    it('a host speaks only for its own chats: one on another host, or unknown, is refused by name', async () => {
      const { built, rpc, makeAddress } = await setup();
      try {
        await makeAddress('Phone');
        const refusal = {
          code: 'forbidden',
          message: needsPerson('use webhooks as a chat on another host').message,
        };
        expect((await rpc('c1', 'list')).ok).toBe(true);
        expect((await rpc('c1', 'list', {}, 'd2')).error).toEqual(refusal);
        expect((await rpc('no-such-chat', 'list')).error).toEqual(refusal);
      } finally {
        await built.app.close();
      }
    });

    it('lists are open to every chat; secrets, the log and changes need access', async () => {
      const { built, api, rpc, makeAddress } = await setup();
      try {
        const { address } = await makeAddress('Phone');
        expect((await api('GET', '/api/webhook-access')).body).toEqual({
          mode: 'list',
          chatIds: [],
        });
        const list = await rpc('c1', 'list');
        expect(list.ok).toBe(true);
        expect((list.result as { webhooks: { name: string }[] }).webhooks[0]?.name).toBe('Phone');
        const got = await rpc('c1', 'get', { webhook: 'phone' });
        expect(got.ok).toBe(true);
        expect((got.result as { secret?: string }).secret).toBeUndefined();
        for (const [op, body] of [
          ['create', { name: 'New', sender: 'bearer' }],
          ['update', { webhook: 'Phone', name: 'X' }],
          ['rotate', { webhook: 'Phone' }],
          ['delete', { webhook: 'Phone' }],
          ['group_create', { name: 'G' }],
          ['requests', { webhook: 'Phone' }],
          ['request', { id: 'r_x' }],
        ] as const) {
          const r = await rpc('c1', op, body);
          expect(r.ok, op).toBe(false);
          expect(r.error?.code, op).toBe('forbidden');
          expect(r.error?.message, op).toMatch(/Jobs → Webhooks → Chat access/);
        }
        expect(built.jobs.getAddress(address.id)?.name).toBe('Phone');
        // Allow the chat: the tools work, and an existing secret still does not show.
        const put = await api('PUT', '/api/webhook-access', { mode: 'list', chatIds: ['c1'] });
        expect(put.status).toBe(200);
        expect(JSON.parse(readFileSync(join(dir, 'webhook-access.json'), 'utf8'))).toEqual({
          mode: 'list',
          chatIds: ['c1'],
        });
        const again = await rpc('c1', 'get', { webhook: 'Phone', showSecret: true });
        expect(again.error?.code).toBe('forbidden');
        // Another chat is still refused; Any chat lets it in.
        expect((await rpc('c2', 'rotate', { webhook: 'Phone' })).ok).toBe(false);
        await api('PUT', '/api/webhook-access', { mode: 'any', chatIds: [] });
        expect((await rpc('c2', 'rotate', { webhook: 'Phone', keepOldFor: '1h' })).ok).toBe(true);
        expect(
          (await api('PUT', '/api/webhook-access', { mode: 'nobody', chatIds: [] })).status,
        ).toBe(400);
      } finally {
        await built.app.close();
      }
    });

    it('create, update, rotate, groups and requests work for an allowed chat, naming things by name', async () => {
      const { built, api, rpc, send, bearer } = await setup();
      try {
        await api('PUT', '/api/webhook-access', { mode: 'any', chatIds: [] });
        const made = await rpc('c1', 'create', { name: 'Phone', sender: 'bearer' });
        expect(made.ok).toBe(true);
        const m = made.result as { secret: string; path: string; webhook: { id: string } };
        expect(m.path).toBe(`/api/webhooks/${m.webhook.id}`);
        expect((await send(m.path, { hello: 1 }, bearer(m.secret))).statusCode).toBe(200);
        // Sender names: a preset by its label, "other", and an unknown one.
        expect(
          (
            (await rpc('c1', 'create', { name: 'Repo', sender: 'GitHub' })).result as {
              webhook: { sender: string };
            }
          ).webhook.sender,
        ).toBe('GitHub');
        expect(
          (
            await rpc('c1', 'create', {
              name: 'Odd',
              sender: 'other',
              check: { type: 'token', from: { in: 'header', name: 'x-key' } },
            })
          ).ok,
        ).toBe(true);
        expect((await rpc('c1', 'create', { name: 'Bad', sender: 'nonsense' })).error?.code).toBe(
          'invalid_input',
        );
        const grp = await rpc('c1', 'group_create', {
          name: 'Personal messages',
          webhooks: ['Phone', 'repo'],
        });
        expect((grp.result as { addresses: string[] }).addresses).toHaveLength(2);
        const groups = await rpc('c1', 'groups');
        expect(
          (groups.result as { groups: { name: string; webhooks: string[] }[] }).groups[0],
        ).toMatchObject({ name: 'Personal messages', webhooks: ['Phone', 'Repo'] });
        expect(
          (await rpc('c1', 'group_remove', { group: 'personal messages', webhooks: ['Repo'] })).ok,
        ).toBe(true);
        expect(
          (await rpc('c1', 'group_add', { group: 'Personal messages', webhooks: ['Odd'] })).ok,
        ).toBe(true);
        expect(
          (await rpc('c1', 'group_rename', { group: 'Personal messages', name: 'Mine' })).ok,
        ).toBe(true);
        const listed = await rpc('c1', 'list', { group: 'Mine' });
        expect(
          (listed.result as { webhooks: { name: string; requestsToday: number }[] }).webhooks.map(
            (w) => w.name,
          ),
        ).toEqual(['Phone', 'Odd']);
        expect(
          (listed.result as { webhooks: { requestsToday: number }[] }).webhooks[0]?.requestsToday,
        ).toBe(1);
        const reqs = await rpc('c1', 'requests', { group: 'Mine', filter: 'payload.hello = 1' });
        expect((reqs.result as WebhookRequestPage).total).toBe(1);
        const one = await rpc('c1', 'request', {
          id: (reqs.result as WebhookRequestPage).requests[0]!.id,
        });
        expect(JSON.parse((one.result as { body: string }).body)).toEqual({ hello: 1 });
        // Exactly one of webhook and group; unknown names say so.
        expect((await rpc('c1', 'requests', {})).error?.code).toBe('invalid_input');
        expect((await rpc('c1', 'requests', { webhook: 'Phone', group: 'Mine' })).error?.code).toBe(
          'invalid_input',
        );
        expect((await rpc('c1', 'get', { webhook: 'Nope' })).error?.code).toBe('not_found');
        // Update the sender and rename.
        const upd = await rpc('c1', 'update', { webhook: 'Odd', name: 'Odder', sender: 'Stripe' });
        expect(upd.result).toMatchObject({ name: 'Odder', sender: 'Stripe' });
        expect(built.jobs.getAddress((upd.result as { id: string }).id)?.check.type).toBe(
          'signature',
        );
        // Rotate returns the new secret and when the old one stops.
        const rot = await rpc('c1', 'rotate', { webhook: 'Phone', keepOldFor: '1h' });
        expect(
          (rot.result as { secret: string; oldSecretValidUntil: string }).oldSecretValidUntil,
        ).toMatch(/^\d{4}-/);
        // Deleting a group ends its subscriptions and keeps its webhooks.
        expect((await rpc('c1', 'group_delete', { group: 'Mine' })).ok).toBe(true);
        expect((await rpc('c1', 'delete', { webhook: 'Odder' })).ok).toBe(true);
        expect(
          built.jobs
            .listAddresses()
            .map((a) => a.name)
            .sort(),
        ).toEqual(['Phone', 'Repo']);
        // Bad arguments are named.
        const bad = await rpc('c1', 'create', { name: 'x' });
        expect(bad.error?.code).toBe('invalid_input');
        expect(bad.error?.message).toMatch(/sender/);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('chat tools: secrets, checks and why a request was turned away', () => {
    const TOKEN = { type: 'token', from: { in: 'header', name: 'x-key' } } as const;

    it('other needs a check, and a check or handshake needs other; none has no secret', async () => {
      const { built, api, rpc } = await setup();
      try {
        await api('PUT', '/api/webhook-access', { mode: 'any', chatIds: [] });
        const bare = await rpc('c1', 'create', { name: 'A', sender: 'other' });
        expect(bare.error?.code).toBe('invalid_input');
        expect(bare.error?.message).toMatch(/check/);
        expect(
          (await rpc('c1', 'create', { name: 'B', sender: 'bearer', check: TOKEN })).error?.code,
        ).toBe('invalid_input');
        const made = await rpc('c1', 'create', {
          name: 'C',
          sender: 'other',
          check: TOKEN,
          secret: 'mine',
          handshake: { type: 'echo', when: { field: 't', is: 'v' }, value: 'c', reply: 'text' },
        });
        expect(made.ok).toBe(true);
        const c = made.result as { secret: string; webhook: { sender: string; check: unknown } };
        expect(c).toMatchObject({ secret: 'mine', webhook: { sender: 'other', check: TOKEN } });
        const none = await rpc('c1', 'create', { name: 'N', sender: 'none' });
        expect(none.ok).toBe(true);
        expect(none.result).toMatchObject({ webhook: { sender: 'none' } });
        expect((none.result as { secret?: string }).secret).toBeUndefined();
        expect(
          (await rpc('c1', 'create', { name: 'N2', sender: 'none', secret: 'x' })).error?.code,
        ).toBe('invalid_input');
        // Update: a new check on an "other" webhook, a handshake removed with null, a secret replaced.
        const upd = await rpc('c1', 'update', {
          webhook: 'C',
          check: { type: 'token', from: { in: 'query', name: 'k' } },
          handshake: null,
          secret: 'next',
        });
        expect(upd.ok).toBe(true);
        const a = built.jobs.listAddresses().find((x) => x.name === 'C')!;
        expect(a.check).toEqual({ type: 'token', from: { in: 'query', name: 'k' } });
        expect(a.handshake).toBeUndefined();
        expect(a.secret).toBe('next');
        // A check on a webhook that is not "other" is refused; so is a sender of other with none.
        expect((await rpc('c1', 'update', { webhook: 'N', check: TOKEN })).error?.code).toBe(
          'invalid_input',
        );
        expect((await rpc('c1', 'update', { webhook: 'N', sender: 'other' })).error?.code).toBe(
          'invalid_input',
        );
        expect((await rpc('c1', 'update', { webhook: 'N', secret: 'x' })).error?.code).toBe(
          'invalid_input',
        );
        expect(
          (await rpc('c1', 'update', { webhook: 'N', sender: 'other', check: TOKEN })).ok,
        ).toBe(true);
      } finally {
        await built.app.close();
      }
    });

    it('a chat is given a secret only when it rotates one, never an existing one', async () => {
      const { built, api, rpc, makeAddress } = await setup();
      try {
        await makeAddress('Phone');
        // Anyone sees the check; no chat sees an existing secret.
        const open = await rpc('c1', 'get', { webhook: 'Phone' });
        expect(open.result).toMatchObject({ sender: 'bearer', check: { type: 'token' } });
        expect(JSON.stringify(open.result)).not.toMatch(/secret/i);
        expect((await rpc('c1', 'get', { webhook: 'Phone', showSecret: true })).error?.code).toBe(
          'forbidden',
        );
        await api('PUT', '/api/webhook-access', { mode: 'list', chatIds: ['c1'] });
        expect(JSON.stringify((await rpc('c1', 'get', { webhook: 'Phone' })).result)).not.toMatch(
          /secret/i,
        );
        const rot = await rpc('c1', 'rotate', { webhook: 'Phone', keepOldFor: '1h' });
        const fresh = (rot.result as { secret: string }).secret;
        expect(fresh).toMatch(/\S/);
        expect(rot.result).not.toHaveProperty('webhook.secret');
        expect(rot.result).not.toHaveProperty('webhook.previousSecret');
        expect((await rpc('c1', 'get', { webhook: 'Phone', showSecret: true })).error?.code).toBe(
          'forbidden',
        );
        // Ending the old secret now.
        expect((await rpc('c2', 'end_previous_secret', { webhook: 'Phone' })).error?.code).toBe(
          'forbidden',
        );
        expect((await rpc('c1', 'end_previous_secret', { webhook: 'Phone' })).ok).toBe(true);
        const after = (await api('GET', '/api/addresses')).body;
        expect(JSON.stringify(after)).not.toContain('previousSecret');
      } finally {
        await built.app.close();
      }
    });

    it('says why the last request was turned away, with the signatures only to a person', async () => {
      const { built, api, rpc, send, makeAddress, bearer } = await setup();
      try {
        await api('PUT', '/api/webhook-access', { mode: 'any', chatIds: [] });
        const sig = await rpc('c1', 'create', {
          name: 'Signed',
          sender: 'other',
          check: { type: 'signature', header: 'x-sig', hash: 'sha256', encoding: 'hex' },
        });
        const id = (sig.result as { webhook: { id: string } }).webhook.id;
        expect(
          (await send(`/api/webhooks/${id}`, { a: 1 }, { ...JSON_HEADERS, 'x-sig': 'beef' }))
            .statusCode,
        ).toBe(401);
        const plain = (await rpc('c1', 'get', { webhook: 'Signed' })).result as {
          lastRejection: { code: string; signature?: unknown };
        };
        expect(plain.lastRejection).toMatchObject({ code: 'mismatch' });
        expect(plain.lastRejection.signature).toBeUndefined();
        // A chat is never given the signature that was expected: it would sign that request.
        const page = (await rpc('c1', 'requests', { webhook: 'Signed' }))
          .result as WebhookRequestPage;
        expect(page.requests[0]).not.toHaveProperty('signature');
        const one = (await rpc('c1', 'request', { id: page.requests[0]!.id })).result as object;
        expect(one).toMatchObject({ outcome: 'rejected', rejected: { code: 'mismatch' } });
        expect(one).not.toHaveProperty('signature');
        // The person's app is.
        const mine = (await api('GET', `/api/webhook-requests/${page.requests[0]!.id}`)).body;
        expect(mine).toMatchObject({ signature: { received: 'beef' } });
        // A request that was taken has no rejection.
        const { address, secret } = await makeAddress('Good');
        await send(`/api/webhooks/${address.id}`, {}, bearer(secret));
        const good = (await rpc('c1', 'requests', { webhook: 'Good' }))
          .result as WebhookRequestPage;
        const taken = (await rpc('c1', 'request', { id: good.requests[0]!.id })).result as object;
        expect(taken).not.toHaveProperty('rejected');
        expect(taken).not.toHaveProperty('signature');
      } finally {
        await built.app.close();
      }
    });
  });

  describe('telling the chat', () => {
    it('deleting a group tells each chat that listened to it which subscription ended and why', async () => {
      const { built, api, rpc, makeAddress, notices } = await setup();
      try {
        await api('PUT', '/api/webhook-access', { mode: 'any', chatIds: [] });
        const { address } = await makeAddress('Phone');
        const group = (
          await api('POST', '/api/webhook-groups', { name: 'Mine', addresses: [address.id] })
        ).body;
        await rpc('c1', 'subscribe', { group: 'Mine', filter: 'true', description: 'Anything' });
        await rpc('c2', 'subscribe', { group: 'Mine', filter: 'true', description: 'Other' });
        expect((await api('DELETE', `/api/webhook-groups/${group.id}`)).status).toBe(200);
        expect(notices('c1')).toEqual([
          'Your subscription "Anything" has ended: the group "Mine" was deleted.',
        ]);
        expect(notices('c2')).toEqual([
          'Your subscription "Other" has ended: the group "Mine" was deleted.',
        ]);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('subscriptions', () => {
    it('with access: made on, delivers into the chat, listed, updated, ended', async () => {
      const { built, api, rpc, send, spawns, makeAddress, bearer } = await setup();
      try {
        await api('PUT', '/api/webhook-access', { mode: 'list', chatIds: ['c1'] });
        const { address, secret } = await makeAddress('Royal Mail');
        const r = await rpc('c1', 'subscribe', {
          webhook: 'Royal Mail',
          filter: "payload.status = 'delivered'",
          description: 'Parcel delivered',
        });
        expect(r.ok).toBe(true);
        const res = r.result as {
          pending: boolean;
          subscription: { id: string; description: string; pending: boolean };
        };
        expect(res.pending).toBe(false);
        const job = built.jobs.subscriptions.get(res.subscription.id)!;
        expect(job).toMatchObject({
          line: 'Parcel delivered',
          chatId: 'c1',
          filter: "payload.status = 'delivered'",
        });
        expect(job.expiresAt).toBeUndefined();
        const hit = await send(
          `/api/webhooks/${address.id}`,
          { status: 'delivered' },
          bearer(secret),
        );
        expect(hit.json().results[0]).toMatchObject({ jobId: job.id });
        expect(hit.json().results[0].status).not.toBe('filter-rejected');
        const miss = await send(`/api/webhooks/${address.id}`, { status: 'out' }, bearer(secret));
        expect(miss.json().results[0].status).toBe('filter-rejected');
        void spawns;
        // The log names the subscription as what was reached.
        const log = (await api<WebhookRequestPage>('GET', `/api/addresses/${address.id}/requests`))
          .body;
        expect(log.requests[1]?.reached).toEqual([
          expect.objectContaining({
            jobId: job.id,
            chatId: 'c1',
            subscription: true,
            name: 'Parcel delivered',
          }),
        ]);
        expect(log.requests[0]?.reached).toEqual([]);
        // The chat sees its own, changes it, and ends it. Another chat cannot.
        expect(
          ((await rpc('c1', 'subscriptions')).result as { subscriptions: unknown[] }).subscriptions,
        ).toHaveLength(1);
        expect(
          ((await rpc('c2', 'subscriptions')).result as { subscriptions: unknown[] }).subscriptions,
        ).toHaveLength(0);
        expect((await rpc('c2', 'unsubscribe', { subscription: job.id })).error?.code).toBe(
          'not_found',
        );
        const upd = await rpc('c1', 'subscription_update', {
          subscription: job.id,
          filter: 'true',
          description: 'Anything',
        });
        expect(upd.result).toMatchObject({ description: 'Anything', filter: 'true' });
        expect(built.jobs.subscriptions.get(job.id)?.line).toBe('Anything');
        expect((await rpc('c1', 'unsubscribe', { subscription: job.id })).ok).toBe(true);
        expect(built.jobs.subscriptions.get(job.id)).toBeUndefined();
        // Bad filters are refused when subscribing.
        expect(
          (await rpc('c1', 'subscribe', { webhook: 'Royal Mail', filter: '(((', description: 'x' }))
            .error?.code,
        ).toBe('invalid_input');
      } finally {
        await built.app.close();
      }
    });

    it('without access: made switched off; Allow turns it on and lists the chat; Deny deletes it', async () => {
      const { built, api, rpc, send, makeAddress, bearer, notices } = await setup();
      try {
        const { address, secret } = await makeAddress('Royal Mail');
        const group = (
          await api('POST', '/api/webhook-groups', { name: 'Deliveries', addresses: [address.id] })
        ).body;
        const r = await rpc('c1', 'subscribe', {
          group: 'Deliveries',
          filter: 'true',
          description: 'Deliveries',
        });
        expect(r.ok).toBe(true);
        const res = r.result as {
          pending: boolean;
          targetKind: string;
          target: { name: string };
          message: string;
          subscription: { id: string };
        };
        expect(res).toMatchObject({
          pending: true,
          targetKind: 'group',
          target: { name: 'Deliveries' },
        });
        expect(res.message).toMatch(/asked/);
        const id = res.subscription.id;
        expect((await api('GET', `/api/webhook-subscriptions/${id}`)).body).toEqual({
          state: 'pending',
          chatId: 'c1',
        });
        // Not delivering while it waits.
        expect((await send(`/api/webhooks/${address.id}`, {}, bearer(secret))).json()).toEqual({
          results: [],
        });
        // Allow.
        const allowed = await api('POST', `/api/webhook-subscriptions/${id}/allow`);
        expect(allowed.status).toBe(200);
        expect(allowed.body).toMatchObject({
          state: 'allowed',
          chatId: 'c1',
          access: { mode: 'list', chatIds: ['c1'] },
        });
        expect((await api('GET', `/api/webhook-subscriptions/${id}`)).body.state).toBe('allowed');
        expect(notices('c1')).toEqual([
          'Your subscription "Deliveries" to the group "Deliveries" is now on: the user allowed this chat to use webhooks.',
        ]);
        expect(
          (await send(`/api/webhooks/${address.id}`, {}, bearer(secret))).json().results,
        ).toHaveLength(1);
        // The chat now has access: its next subscription is on at once.
        const second = await rpc('c1', 'subscribe', {
          group: 'Deliveries',
          filter: 'true',
          description: 'Again',
        });
        expect((second.result as { pending: boolean }).pending).toBe(false);
        // Deny: another chat asks and is refused.
        const asked = await rpc('c2', 'subscribe', {
          webhook: 'Royal Mail',
          filter: 'true',
          description: 'Me too',
        });
        const id2 = (asked.result as { subscription: { id: string } }).subscription.id;
        expect((await api('POST', `/api/webhook-subscriptions/${id2}/deny`)).body).toEqual({
          state: 'gone',
        });
        expect(built.jobs.subscriptions.get(id2)).toBeUndefined();
        expect(notices('c2')).toEqual([
          'Your subscription "Me too" to the webhook "Royal Mail" was removed: the user did not allow this chat to subscribe.',
        ]);
        expect((await api('GET', `/api/webhook-subscriptions/${id2}`)).body.state).toBe('gone');
        expect((await api('POST', `/api/webhook-subscriptions/${id2}/allow`)).status).toBe(404);
        // The group's own jobs are listed against it.
        expect(built.jobs.getGroup(group.id)?.jobCount).toBe(2);
      } finally {
        await built.app.close();
      }
    });
  });
});
