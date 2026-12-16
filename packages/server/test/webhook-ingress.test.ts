// The webhook routes end to end: body types, raw-byte signing, handshakes,
// header redaction, the shared URL and its old Todoist address, the size limit,
// and the record of the last request.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { WEBHOOK_PRESETS, webhookPreset, type JobCreateBody } from '@patch/wire/jobs';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { JobLogs } from '../src/jobs/logs.js';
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

  async function setup() {
    const registry = Registry.load(dir);
    const link = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink: link });
    const hook = (trigger: Record<string, unknown>, extra: Partial<JobCreateBody> = {}) =>
      built.jobs.create({
        name: 'hook',
        trigger: { type: 'webhook', ...trigger } as unknown as JobCreateBody['trigger'],
        action: ACTION,
        ...extra,
      });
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
    return { built, link, hook, spawns, last, post, addr };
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
        expect(prompt).toContain('event push');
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
  });

  describe('handshakes', () => {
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
