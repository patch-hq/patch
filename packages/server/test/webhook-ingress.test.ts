// The webhook routes end to end: body types, raw-byte signing, handshakes,
// header redaction, the shared URL and its old Todoist address, the size limit,
// and the record of the last request.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { ulid } from 'ulid';
import {
  HANDSHAKE_WINDOW_MS,
  WEBHOOK_PRESETS,
  webhookPreset,
  type JobCreateBody,
} from '@patch/wire/jobs';
import { DELIVERY_MEMORY_CAP } from '../src/jobs/webhook/deliveries.js';
import { buildAll } from '../src/app.js';
import { NeedsPersonError, type AddressBook } from '../src/jobs/webhook/addresses.js';
import { Registry } from '../src/registry.js';
import { JobLogs } from '../src/jobs/logs.js';
import { RequestLog } from '../src/jobs/webhook/requests.js';
import type { JobStore } from '../src/jobs/store.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const ACTION = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' } as const;
const NONE = { type: 'none' } as const;

describe('webhook ingress', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-webhook-ingress-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup(logger: boolean | object = false) {
    const registry = Registry.load(dir);
    const link = new InProcessHostLink();
    const built = await buildAll({ logger, registry, hostLink: link });
    const hook = (trigger: Record<string, unknown>, extra: Partial<JobCreateBody> = {}) =>
      built.jobs.create(
        {
          name: 'hook',
          trigger: { type: 'webhook', ...trigger } as unknown as JobCreateBody['trigger'],
          action: ACTION,
          ...extra,
        },
        { person: true },
      );
    const addr = (job: { trigger: { type: string } }) =>
      (job.trigger as unknown as { address: string }).address;
    const spawns = () => link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    const last = (id: string) => new JobLogs(dir).readLast(id);
    const post = (
      url: string,
      payload: string | Buffer,
      headers: Record<string, string> = { 'content-type': 'application/json' },
      method: 'POST' | 'GET' | 'HEAD' = 'POST',
    ) => built.app.inject({ method, url, headers, payload });
    /** The address's request log, newest first. */
    const requests = async (id: string) =>
      (await new RequestLog(dir, console).read([{ id, name: id }], {})).requests;
    return { built, link, hook, spawns, last, post, addr, requests };
  }

  describe('bodies', () => {
    it('reads JSON, form and text bodies into the payload', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const json = hook({ check: NONE }, { filter: "payload.a = 'x'" });
        const form = hook(
          { check: NONE },
          { filter: "payload.a = '1' and payload.b = 'two words'" },
        );
        const text = hook({ check: NONE }, { filter: "payload = 'hello there'" });
        const ct = (c: string) => ({ 'content-type': c });
        expect(
          (await post(`/api/webhooks/${addr(json)}`, '{"a":"x"}', ct('application/json'))).json()
            .status,
        ).toBe('sent');
        expect(
          (
            await post(
              `/api/webhooks/${addr(form)}`,
              'a=1&b=two+words',
              ct('application/x-www-form-urlencoded'),
            )
          ).json().status,
        ).toBe('sent');
        expect(
          (await post(`/api/webhooks/${addr(text)}`, 'hello there', ct('text/plain'))).json()
            .status,
        ).toBe('sent');
        expect(
          (
            await post(`/api/webhooks/${addr(text)}`, 'hello there', ct('application/octet-stream'))
          ).json().status,
        ).toBe('sent');
        expect(spawns()).toHaveLength(4);
        const no = await post(`/api/webhooks/${addr(json)}`, '{"a":"y"}');
        expect(no.json().status).toBe('filter-rejected');
      } finally {
        await built.app.close();
      }
    });

    it('answers a body that is not JSON but says it is with 400', async () => {
      const { built, hook, post, addr } = await setup();
      try {
        const j = hook({ check: NONE });
        expect((await post(`/api/webhooks/${addr(j)}`, '{nope')).statusCode).toBe(400);
      } finally {
        await built.app.close();
      }
    });

    it('answers GET and HEAD, reading values from the query', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const j = hook({ check: { type: 'token', from: { in: 'query', name: 'k' } }, secret: 's' });
        expect((await post(`/api/webhooks/${addr(j)}?k=s`, '', {}, 'GET')).statusCode).toBe(200);
        expect((await post(`/api/webhooks/${addr(j)}?k=s`, '', {}, 'HEAD')).statusCode).toBe(200);
        expect((await post(`/api/webhooks/${addr(j)}?k=bad`, '', {}, 'GET')).statusCode).toBe(401);
        expect(spawns()).toHaveLength(2);
      } finally {
        await built.app.close();
      }
    });

    it('verifies a signature over the bytes received, not a re-encoding', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const j = hook({ check: webhookPreset('github')!.check, secret: 'k' });
        const body = '{ "a" :   1,\n"b":"\\u00e9" }';
        const sig = `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`;
        const res = await post(`/api/webhooks/${addr(j)}`, body, {
          'content-type': 'application/json',
          'x-hub-signature-256': sig,
        });
        expect(res.statusCode).toBe(200);
        expect(spawns()).toHaveLength(1);
      } finally {
        await built.app.close();
      }
    });

    it('takes a 24 MB body and refuses one over 25 MB', async () => {
      const { built, hook, post, addr } = await setup();
      try {
        const j = hook({ check: NONE }, { filter: 'false' });
        const fill = (mb: number) => JSON.stringify({ pad: 'a'.repeat(mb * 1024 * 1024) });
        expect((await post(`/api/webhooks/${addr(j)}`, fill(24))).statusCode).toBe(200);
        expect((await post(`/api/webhooks/${addr(j)}`, fill(26))).statusCode).toBe(413);
      } finally {
        await built.app.close();
      }
    });

    it('shows a chat only the start of a very large event', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const j = hook({ check: NONE });
        await post(`/api/webhooks/${addr(j)}`, JSON.stringify({ pad: 'a'.repeat(200_000) }));
        const { event } = (
          spawns()[0]!.event as unknown as { source: { event: { truncated: string } } }
        ).source;
        expect(event.truncated.length).toBeLessThan(25_000);
        expect(event.truncated).toContain('more characters not shown');
      } finally {
        await built.app.close();
      }
    });
  });

  describe('headers', () => {
    it('are in scope for filters and templates, minus the proof, authorization and cookie', async () => {
      const { built, hook, spawns, last, post, addr } = await setup();
      try {
        const j = hook(
          { check: webhookPreset('github')!.check, secret: 'k' },
          {
            filter: 'headers."x-github-event" = "push"',
            action: { ...ACTION, prompt: 'event {{headers.x-github-event}}' },
          },
        );
        const body = '{"ref":"main"}';
        const headers = {
          'content-type': 'application/json',
          'x-github-event': 'push',
          'x-hub-signature-256': `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`,
          authorization: 'Bearer leaked-token',
          cookie: 'session=leaked-cookie',
        };
        expect((await post(`/api/webhooks/${addr(j)}`, body, headers)).json().status).toBe('sent');
        const prompt = (spawns()[0]!.event as { prompt: string }).prompt;
        expect(prompt).toMatch(/^event ⟦webhook (\w+)⟧push⟦\/webhook \1⟧$/);
        for (const secret of ['leaked-token', 'leaked-cookie', headers['x-hub-signature-256']]) {
          expect(prompt).not.toContain(secret);
          expect(JSON.stringify(last(addr(j)))).not.toContain(secret);
        }
        expect(last(addr(j)).received?.headers['x-github-event']).toBe('push');
        expect(last(addr(j)).received?.headers['authorization']).toBe('••••');
      } finally {
        await built.app.close();
      }
    });

    it("name a GitHub delivery's event and id as github.event and github.delivery", async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const j = hook(
          { preset: 'github', check: webhookPreset('github')!.check, secret: 'k' },
          {
            filter: "github.event = 'check_suite'",
            action: { ...ACTION, prompt: '{{github.event}} {{github.delivery}}' },
          },
        );
        const send = (event: string) => {
          const body = '{"action":"completed"}';
          return post(`/api/webhooks/${addr(j)}`, body, {
            'content-type': 'application/json',
            'x-github-event': event,
            'x-github-delivery': 'd-123',
            'x-hub-signature-256': `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`,
          });
        };
        await send('workflow_run');
        await send('check_suite');
        expect(spawns()).toHaveLength(1);
        const prompt = (spawns()[0]!.event as { prompt: string }).prompt;
        expect(prompt).toMatch(
          /^⟦webhook (\w+)⟧check_suite⟦\/webhook \1⟧ ⟦webhook \1⟧d-123⟦\/webhook \1⟧$/,
        );
      } finally {
        await built.app.close();
      }
    });
  });

  describe('handshakes', () => {
    it('are opened by no caller that does not say a person asked or was asked', async () => {
      const { built } = await setup();
      try {
        const { check, handshake } = webhookPreset('notion')!;
        const book = built.jobs as unknown as AddressBook;
        const address = { id: 'a_new', name: 'Notion', check, ...(handshake && { handshake }) };
        expect(() => book.createStandaloneAddress(address)).toThrow(NeedsPersonError);
        const asked = { person: false, asked: true };
        const made = book.createStandaloneAddress(address, asked);
        expect(made.handshakeUntil).toBeGreaterThan(Date.now());
      } finally {
        await built.app.close();
      }
    });

    it('echoes a challenge back, as text or JSON, only once the check passes', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const slack = webhookPreset('slack')!;
        const j = hook({ check: slack.check, secret: 'k', handshake: slack.handshake });
        const body = JSON.stringify({ type: 'url_verification', challenge: 'abc123' });
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = `v0=${createHmac('sha256', 'k').update(`v0:${ts}:${body}`).digest('hex')}`;
        const ok = await post(`/api/webhooks/${addr(j)}`, body, {
          'content-type': 'application/json',
          'x-slack-request-timestamp': ts,
          'x-slack-signature': sig,
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toBe('abc123');
        expect(ok.headers['content-type']).toMatch(/text\/plain/);
        expect((await post(`/api/webhooks/${addr(j)}`, body)).statusCode).toBe(401);

        const asJson = hook({
          check: NONE,
          handshake: {
            type: 'echo',
            when: { field: 'type', is: 'ping' },
            value: 'data.token',
            reply: 'json',
          },
        });
        const res = await post(
          `/api/webhooks/${addr(asJson)}`,
          JSON.stringify({ type: 'ping', data: { token: 't1' } }),
        );
        expect(res.json()).toEqual({ token: 't1' });
        expect(spawns()).toHaveLength(0);
      } finally {
        await built.app.close();
      }
    });

    it('saves the first value offered as the secret, once, and then verifies with it', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const notion = webhookPreset('notion')!;
        const j = hook({ check: notion.check, handshake: notion.handshake });
        const url = `/api/webhooks/${addr(j)}`;
        expect((await post(url, JSON.stringify({ verification_token: 'tok-1' }))).json()).toEqual({
          status: 'handshake',
        });
        expect((built.jobs as JobStore).getAddress(addr(j))).toMatchObject({ secret: 'tok-1' });
        // Offered again, it is just an unsigned request now.
        expect((await post(url, JSON.stringify({ verification_token: 'tok-2' }))).statusCode).toBe(
          401,
        );
        expect((built.jobs as JobStore).getAddress(addr(j))).toMatchObject({ secret: 'tok-1' });
        const body = '{"type":"page.created"}';
        const good = await post(url, body, {
          'content-type': 'application/json',
          'x-notion-signature': `sha256=${createHmac('sha256', 'tok-1').update(body).digest('hex')}`,
        });
        expect(good.json().status).toBe('sent');
        expect(spawns()).toHaveLength(1);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('a handshake that sets the secret', () => {
    const notion = webhookPreset('notion')!;
    const offer = (token: string) => JSON.stringify({ verification_token: token });

    it('is refused and logged once the address’s window has closed', async () => {
      const { built, hook, post, last, addr, requests } = await setup();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const j = hook({ check: notion.check, handshake: notion.handshake });
        const url = `/api/webhooks/${addr(j)}`;
        const store = built.jobs as JobStore;
        expect(store.getAddress(addr(j))?.handshakeUntil).toBe(Date.now() + HANDSHAKE_WINDOW_MS);
        vi.setSystemTime(Date.now() + HANDSHAKE_WINDOW_MS);
        expect((await post(url, offer('attacker'))).statusCode).toBe(401);
        expect(store.getAddress(addr(j))).not.toHaveProperty('secret');
        expect(last(addr(j)).rejected?.rejected).toEqual({ code: 'handshake-closed' });
        expect((await requests(addr(j))).map((r) => [r.outcome, r.rejected?.code])).toEqual([
          ['rejected', 'handshake-closed'],
        ]);
      } finally {
        vi.useRealTimers();
        await built.app.close();
      }
    });

    it('takes one caller’s secret inside the window; a second caller’s is an unsigned request', async () => {
      const { built, hook, post, addr, requests } = await setup();
      try {
        const j = hook({ check: notion.check, handshake: notion.handshake });
        const url = `/api/webhooks/${addr(j)}`;
        const store = built.jobs as JobStore;
        expect((await post(url, offer('first'))).json()).toEqual({ status: 'handshake' });
        expect(store.getAddress(addr(j))).not.toHaveProperty('handshakeUntil');
        expect((await post(url, offer('second'))).statusCode).toBe(401);
        expect(store.getAddress(addr(j))?.secret).toBe('first');
        expect((await requests(addr(j))).map((r) => r.outcome)).toEqual(['rejected', 'handshake']);
      } finally {
        await built.app.close();
      }
    });

    it('is taken again only after the address is re-armed, which drops the old secret', async () => {
      const { built, hook, post, addr } = await setup();
      try {
        const j = hook({ check: notion.check, handshake: notion.handshake });
        const url = `/api/webhooks/${addr(j)}`;
        const store = built.jobs as JobStore;
        await post(url, offer('first'));
        store.rotateSecret(addr(j), 'rotated', Date.now() + 60_000);
        const armed = store.armHandshake(addr(j));
        expect(armed).not.toHaveProperty('secret');
        expect(armed).not.toHaveProperty('previousSecret');
        expect(armed.handshakeUntil).toBeGreaterThan(Date.now());
        expect((await post(url, offer('again'))).json()).toEqual({ status: 'handshake' });
        expect(store.getAddress(addr(j))?.secret).toBe('again');
      } finally {
        await built.app.close();
      }
    });

    it('does not open by a handshake being set on an address, or a secret being cleared', async () => {
      const { built, hook, post, addr } = await setup();
      try {
        const j = hook({ check: notion.check, secret: 'mine' });
        const store = built.jobs as JobStore;
        store.patchAddress(addr(j), { handshake: notion.handshake, secret: null });
        expect(store.getAddress(addr(j))).not.toHaveProperty('handshakeUntil');
        expect((await post(`/api/webhooks/${addr(j)}`, offer('attacker'))).statusCode).toBe(401);
        // An address made with its own secret never waits for one.
        const own = hook({ check: notion.check, handshake: notion.handshake, secret: 'mine' });
        expect(store.getAddress(addr(own))).not.toHaveProperty('handshakeUntil');
        // One with no such handshake has nothing to re-arm.
        const plain = hook({ check: NONE });
        expect(() => store.armHandshake(addr(plain))).toThrow(/no handshake/);
        expect(() => store.armHandshake('a_missing')).toThrow(/no handshake/);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('a delivery sent again', () => {
    const slack = webhookPreset('slack')!;
    const signed = (body: string, ts = String(Math.floor(Date.now() / 1000))) => ({
      'content-type': 'application/json',
      'x-slack-request-timestamp': ts,
      'x-slack-signature': `v0=${createHmac('sha256', 'k').update(`v0:${ts}:${body}`).digest('hex')}`,
    });

    it('is answered `duplicate`, logged, and not dispatched', async () => {
      const { built, hook, spawns, post, addr, requests } = await setup();
      try {
        const j = hook({ check: slack.check, secret: 'k' });
        const url = `/api/webhooks/${addr(j)}`;
        const body = '{"event":"order.paid"}';
        const headers = signed(body);
        expect((await post(url, body, headers)).json().status).toBe('sent');
        const again = await post(url, body, headers);
        expect(again.statusCode).toBe(200);
        expect(again.json()).toEqual({ status: 'duplicate' });
        expect(spawns()).toHaveLength(1);
        expect((await requests(addr(j))).map((r) => [r.outcome, r.reached.length])).toEqual([
          ['duplicate', 0],
          ['accepted', 1],
        ]);
        // Another delivery, a second later, is its own.
        const next = signed(body, String(Math.floor(Date.now() / 1000) + 1));
        expect((await post(url, body, next)).json().status).toBe('sent');
        expect(spawns()).toHaveLength(2);
      } finally {
        await built.app.close();
      }
    });

    it('is taken every time by an address whose check cannot tell, as the address says', async () => {
      const { built, hook, spawns, post, addr } = await setup();
      try {
        const j = hook({
          check: { type: 'token', from: { in: 'header', name: 'x-k' } },
          secret: 's',
        });
        const headers = { 'content-type': 'application/json', 'x-k': 's' };
        await post(`/api/webhooks/${addr(j)}`, '{}', headers);
        await post(`/api/webhooks/${addr(j)}`, '{}', headers);
        expect(spawns()).toHaveLength(2);
      } finally {
        await built.app.close();
      }
    });

    it('is refused, and said so, when the address can remember no more', async () => {
      const { built, hook, spawns, post, last, addr } = await setup();
      try {
        const j = hook({ check: slack.check, secret: 'k' });
        const store = built.jobs as JobStore;
        const until = Date.now() + 60_000;
        for (let i = 0; i < DELIVERY_MEMORY_CAP; i++) {
          store.rememberDelivery(addr(j), { key: `k${i}`, until });
        }
        const res = await post(`/api/webhooks/${addr(j)}`, '{}', signed('{}'));
        expect(res.statusCode).toBe(503);
        expect(last(addr(j)).rejected?.rejected).toEqual({ code: 'replay-memory-full' });
        expect(spawns()).toHaveLength(0);
      } finally {
        await built.app.close();
      }
    });

    it('is forgotten with its address', async () => {
      const { built, hook, addr } = await setup();
      try {
        const j = hook({ check: slack.check, secret: 'k' });
        const store = built.jobs as JobStore;
        const id = addr(j);
        store.rememberDelivery(id, { key: 'k', until: Date.now() + 60_000 });
        const file = join(dir, 'webhook-deliveries', `${id}.jsonl`);
        expect(existsSync(file)).toBe(true);
        store.delete(j.id);
        expect(store.getAddress(id)).toBeNull();
        expect(existsSync(file)).toBe(false);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('addresses with several jobs', () => {
    const token = (name: string) => ({ type: 'token', from: { in: 'header', name } }) as const;
    const json = (extra: Record<string, string> = {}) => ({
      'content-type': 'application/json',
      ...extra,
    });

    it('fans one delivery out to every enabled job whose conditions match', async () => {
      const { built, hook, spawns, last, post, addr } = await setup();
      try {
        const a = hook(
          { check: token('x-k'), secret: 'A', addressName: 'Shared' },
          { filter: "payload.kind = 'task'" },
        );
        const b = built.jobs.create({
          name: 'second',
          trigger: { type: 'webhook', address: addr(a) },
          filter: "payload.kind = 'project'",
          action: ACTION,
        });
        const c = built.jobs.create({
          name: 'third',
          trigger: { type: 'webhook', address: addr(a) },
          action: ACTION,
        });
        built.jobs.disable(c.id);
        const res = await post(`/api/webhooks/${addr(a)}`, '{"kind":"task"}', json({ 'x-k': 'A' }));
        expect(res.statusCode).toBe(200);
        expect(
          res.json().results.map((r: { jobId: string; status: string }) => [r.jobId, r.status]),
        ).toEqual([
          [a.id, 'sent'],
          [b.id, 'filter-rejected'],
        ]);
        expect(spawns()).toHaveLength(1);
        expect(last(addr(a)).received?.handled).toBe('fired');
      } finally {
        await built.app.close();
      }
    });

    it('checks once, at the address: a request that fails fires none of the jobs', async () => {
      const { built, hook, spawns, last, post, addr } = await setup();
      try {
        const a = hook({ check: token('x-k'), secret: 'A' });
        built.jobs.create({
          name: 'second',
          trigger: { type: 'webhook', address: addr(a) },
          action: ACTION,
        });
        const res = await post(`/api/webhooks/${addr(a)}`, '{}', json({ 'x-k': 'nope' }));
        expect(res.statusCode).toBe(401);
        expect(spawns()).toHaveLength(0);
        expect(last(addr(a)).rejected?.rejected).toEqual({ code: 'mismatch', field: 'x-k' });
      } finally {
        await built.app.close();
      }
    });

    it.each([
      ['no signature', { check: webhookPreset('github')!.check, secret: 'k' }, 'missing'],
      ['the wrong token', { check: token('x-k'), secret: 'A' }, 'mismatch'],
    ])('refuses one with %s before reading its body, and logs it', async (_n, trigger, code) => {
      const { built, hook, last, post, addr, requests } = await setup();
      try {
        const a = addr(hook(trigger));
        // A body that would fail to parse: a 401 rather than a 400 says it was never read.
        const res = await post(`/api/webhooks/${a}`, '{not json', json({ 'x-k': 'nope' }));
        expect(res.statusCode).toBe(401);
        expect((await requests(a))[0]).toMatchObject({ outcome: 'rejected', rejected: { code } });
        expect(last(a).rejected?.rejected).toMatchObject({ code });
      } finally {
        await built.app.close();
      }
    });

    it('answers 200 with no results when no enabled job listens on the address', async () => {
      const { built, hook, post, addr } = await setup();
      try {
        const a = hook({ check: token('x-k'), secret: 'A' });
        built.jobs.disable(a.id);
        const res = await post(`/api/webhooks/${addr(a)}`, '{}', json({ 'x-k': 'A' }));
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ results: [] });
      } finally {
        await built.app.close();
      }
    });

    it('serves an old per-job or sender URL as an address id', async () => {
      const { built, post, spawns } = await setup();
      try {
        // What migration leaves behind: addresses named by the URL they replace.
        (built.jobs as JobStore).addresses.create({ id: 'todoist', name: 'Todoist', check: NONE });
        built.jobs.create({
          name: 'td',
          trigger: { type: 'webhook', address: 'todoist' },
          action: ACTION,
        });
        expect((await post('/api/webhooks/todoist', '{}', json())).statusCode).toBe(200);
        expect(spawns()).toHaveLength(1);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('the last request', () => {
    it('keeps the latest received and the latest rejected, each overwritten', async () => {
      const { built, hook, last, post, addr } = await setup();
      try {
        const j = hook({ check: webhookPreset('github')!.check, secret: 'k' });
        const url = `/api/webhooks/${addr(j)}`;
        const bad = await post(url, '{"n":1}', {
          'content-type': 'application/json',
          'x-hub-signature-256': 'sha256=00',
        });
        expect(bad.statusCode).toBe(401);
        await post(url, '{"n":2}', {
          'content-type': 'application/json',
          'x-hub-signature-256': 'sha256=11',
        });
        const rejected = last(addr(j)).rejected!;
        expect(rejected).toMatchObject({
          rejected: { code: 'mismatch', field: 'x-hub-signature-256' },
          body: '{"n":2}',
          signature: { received: '11', signedText: '{"n":2}' },
        });
        expect(last(addr(j)).received).toBeUndefined();
        const body = '{"n":3}';
        await post(url, body, {
          'content-type': 'application/json',
          'x-hub-signature-256': `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`,
        });
        expect(last(addr(j)).received).toMatchObject({ body, handled: 'fired' });
        expect(last(addr(j)).rejected?.body).toBe('{"n":2}');
      } finally {
        await built.app.close();
      }
    });
  });

  it('leaves no valid signature for a rejected body in the log, the last request or the server log', async () => {
    const lines: string[] = [];
    const stream = { write: (line: string) => void lines.push(line) };
    const { built, hook, last, post, addr, requests } = await setup({ level: 'info', stream });
    try {
      const j = hook({ check: webhookPreset('github')!.check, secret: 'k' });
      const url = `/api/webhooks/${addr(j)}`;
      const body = '{"run":"theirs"}';
      const valid = createHmac('sha256', 'k').update(body).digest('hex');
      const res = await post(url, body, {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=00',
      });
      expect(res.statusCode).toBe(401);
      const signature = { received: '00', signedText: body };
      expect((await requests(addr(j)))[0]?.signature).toEqual(signature);
      expect(last(addr(j)).rejected?.signature).toEqual(signature);
      const warned = lines.filter((l) => l.includes('webhook: rejected'));
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('mismatch');
      expect(lines.join('')).not.toContain(valid);
      const kept = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'));
      expect(kept.join('')).toContain('theirs');
      expect(kept.join('')).not.toContain(valid);
    } finally {
      await built.app.close();
    }
  });

  /** Every file under the data folder but the ones that are the address's own. */
  const records = () =>
    ['webhooks', 'webhook-requests']
      .flatMap((d) => readdirSync(join(dir, d), { recursive: true, withFileTypes: true }))
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'))
      .join('');

  it('keeps a secret sent in the body or a second header from the job, the log and the last request', async () => {
    const { built, hook, spawns, post, addr } = await setup();
    try {
      const secret = 'pä/ss "w" 1';
      const j = hook(
        { check: { type: 'token', from: { in: 'body', name: 'auth.token' } }, secret },
        {
          action: { ...ACTION, prompt: '{{payload.auth.token}} {{headers.x-copy}} {{payload.n}}' },
        },
      );
      const ascii = JSON.stringify(secret).replace('ä', '\\u00e4').replace('/', '\\/');
      const res = await post(`/api/webhooks/${addr(j)}`, `{"auth":{"token":${ascii}},"n":7}`, {
        'content-type': 'application/json',
        'x-copy': `k=${encodeURIComponent(secret)}`,
      });
      expect(res.json().status).toBe('sent');
      const given = JSON.stringify(spawns()[0]!.event);
      expect(given).toContain('••••');
      expect(given).toContain('7');
      expect(records()).toContain('••••');
      for (const text of [given, records()])
        for (const part of ['ss \\"w', 'ss \\\\\\"w', '%22w%22']) expect(text).not.toContain(part);
    } finally {
      await built.app.close();
    }
  });

  it('keeps no secret a handshake handed over', async () => {
    const { built, hook, post, addr } = await setup();
    try {
      const { check, handshake } = webhookPreset('notion')!;
      const j = hook({ check, handshake });
      await post(`/api/webhooks/${addr(j)}`, '{"verification_token":"tok-1"}');
      expect(records()).toContain('••••');
      expect(records()).not.toContain('tok-1');
    } finally {
      await built.app.close();
    }
  });

  it('takes secrets and valid signatures out of what an older server kept, once', async () => {
    const first = await setup();
    const j = first.hook({ check: webhookPreset('github')!.check, secret: 'topsecret' });
    const id = first.addr(j);
    const at = Date.now();
    await first.built.app.close();
    const old = {
      at,
      rejected: { code: 'mismatch' },
      method: 'POST',
      headers: { 'x-copy': 'topsecret' },
      body: 'topsecret',
      signature: { received: '00', expected: 'valid-one', signedText: 'theirs' },
    };
    const day = new Date(at).toISOString().slice(0, 10);
    const line = {
      ...old,
      id: `r_${ulid(at)}`,
      addressId: id,
      outcome: 'rejected',
      bodyBytes: 9,
      reached: [],
    };
    mkdirSync(join(dir, 'webhook-requests', id), { recursive: true });
    writeFileSync(join(dir, 'webhook-requests', id, `${day}.jsonl`), `${JSON.stringify(line)}\n`);
    writeFileSync(join(dir, 'webhooks', `${id}.rejected.json`), JSON.stringify(old));
    rmSync(join(dir, 'webhook-records-masked'));
    const again = await setup();
    try {
      expect(records()).not.toMatch(/topsecret|valid-one/);
      expect((await again.requests(id))[0]).toMatchObject({ id: line.id, body: '••••' });
      expect(again.last(id).rejected?.signature).toEqual({ received: '00', signedText: 'theirs' });
      expect((again.built.jobs as JobStore).getAddress(id)?.secret).toBe('topsecret');
    } finally {
      await again.built.app.close();
    }
  });

  it('does not serve an address that does not exist', async () => {
    const { built, post } = await setup();
    try {
      expect((await post('/api/webhooks/j_01M9K8BGXY9G2PPKYZ9QGDX1ZW', '{}')).statusCode).toBe(404);
      expect((await post('/api/webhooks/..%2Fx', '{}')).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it('lists every preset once with a distinct id', () => {
    const ids = WEBHOOK_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
