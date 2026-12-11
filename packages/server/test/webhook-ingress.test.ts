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
        trigger: { type: 'webhook', ...trigger } as JobCreateBody['trigger'],
        action: ACTION,
        ...extra,
      });
    const spawns = () => link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    const last = (id: string) => new JobLogs(dir).readLast(id);
    const post = (
      url: string,
      payload: string | Buffer,
      headers: Record<string, string> = { 'content-type': 'application/json' },
      method: 'POST' | 'GET' | 'HEAD' = 'POST',
    ) => built.app.inject({ method, url, headers, payload });
    return { built, link, hook, spawns, last, post };
  }

  describe('bodies', () => {
    it('reads JSON, form and text bodies into the payload', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const json = hook({ check: NONE }, { filter: "payload.a = 'x'" });
        const form = hook(
          { check: NONE },
          { filter: "payload.a = '1' and payload.b = 'two words'" },
        );
        const text = hook({ check: NONE }, { filter: "payload = 'hello there'" });
        const ct = (c: string) => ({ 'content-type': c });
        expect(
          (await post(`/api/webhooks/${json.id}`, '{"a":"x"}', ct('application/json'))).json()
            .status,
        ).toBe('sent');
        expect(
          (
            await post(
              `/api/webhooks/${form.id}`,
              'a=1&b=two+words',
              ct('application/x-www-form-urlencoded'),
            )
          ).json().status,
        ).toBe('sent');
        expect(
          (await post(`/api/webhooks/${text.id}`, 'hello there', ct('text/plain'))).json().status,
        ).toBe('sent');
        expect(
          (
            await post(`/api/webhooks/${text.id}`, 'hello there', ct('application/octet-stream'))
          ).json().status,
        ).toBe('sent');
        expect(spawns()).toHaveLength(4);
        const no = await post(`/api/webhooks/${json.id}`, '{"a":"y"}');
        expect(no.json().status).toBe('filter-rejected');
      } finally {
        await built.app.close();
      }
    });

    it('answers a body that is not JSON but says it is with 400', async () => {
      const { built, hook, post } = await setup();
      try {
        const j = hook({ check: NONE });
        expect((await post(`/api/webhooks/${j.id}`, '{nope')).statusCode).toBe(400);
      } finally {
        await built.app.close();
      }
    });

    it('answers GET and HEAD, reading values from the query', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const j = hook({ check: { type: 'token', from: { in: 'query', name: 'k' } }, secret: 's' });
        expect((await post(`/api/webhooks/${j.id}?k=s`, '', {}, 'GET')).statusCode).toBe(200);
        expect((await post(`/api/webhooks/${j.id}?k=s`, '', {}, 'HEAD')).statusCode).toBe(200);
        expect((await post(`/api/webhooks/${j.id}?k=bad`, '', {}, 'GET')).statusCode).toBe(401);
        expect(spawns()).toHaveLength(2);
      } finally {
        await built.app.close();
      }
    });

    it('verifies a signature over the bytes received, not a re-encoding', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const j = hook({ check: webhookPreset('github')!.check, secret: 'k' });
        const body = '{ "a" :   1,\n"b":"\\u00e9" }';
        const sig = `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`;
        const res = await post(`/api/webhooks/${j.id}`, body, {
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
      const { built, hook, post } = await setup();
      try {
        const j = hook({ check: NONE }, { filter: 'false' });
        const fill = (mb: number) => JSON.stringify({ pad: 'a'.repeat(mb * 1024 * 1024) });
        expect((await post(`/api/webhooks/${j.id}`, fill(24))).statusCode).toBe(200);
        expect((await post(`/api/webhooks/${j.id}`, fill(26))).statusCode).toBe(413);
      } finally {
        await built.app.close();
      }
    });

    it('shows a chat only the start of a very large event', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const j = hook({ check: NONE });
        await post(`/api/webhooks/${j.id}`, JSON.stringify({ pad: 'a'.repeat(200_000) }));
        const prompt = (spawns()[0]!.event as { prompt: string }).prompt;
        expect(prompt.length).toBeLessThan(25_000);
        expect(prompt).toContain('more characters not shown');
      } finally {
        await built.app.close();
      }
    });
  });

  describe('headers', () => {
    it('are in scope for filters and templates, minus the proof, authorization and cookie', async () => {
      const { built, hook, spawns, last, post } = await setup();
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
        expect((await post(`/api/webhooks/${j.id}`, body, headers)).json().status).toBe('sent');
        const prompt = (spawns()[0]!.event as { prompt: string }).prompt;
        expect(prompt).toContain('event push');
        for (const secret of ['leaked-token', 'leaked-cookie', headers['x-hub-signature-256']]) {
          expect(prompt).not.toContain(secret);
          expect(JSON.stringify(last(j.id))).not.toContain(secret);
        }
        expect(last(j.id).received?.headers['x-github-event']).toBe('push');
        expect(last(j.id).received?.headers['authorization']).toBe('••••');
      } finally {
        await built.app.close();
      }
    });
  });

  describe('handshakes', () => {
    it('echoes a challenge back, as text or JSON, only once the check passes', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const slack = webhookPreset('slack')!;
        const j = hook({ check: slack.check, secret: 'k', handshake: slack.handshake });
        const body = JSON.stringify({ type: 'url_verification', challenge: 'abc123' });
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = `v0=${createHmac('sha256', 'k').update(`v0:${ts}:${body}`).digest('hex')}`;
        const ok = await post(`/api/webhooks/${j.id}`, body, {
          'content-type': 'application/json',
          'x-slack-request-timestamp': ts,
          'x-slack-signature': sig,
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toBe('abc123');
        expect(ok.headers['content-type']).toMatch(/text\/plain/);
        expect((await post(`/api/webhooks/${j.id}`, body)).statusCode).toBe(401);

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
          `/api/webhooks/${asJson.id}`,
          JSON.stringify({ type: 'ping', data: { token: 't1' } }),
        );
        expect(res.json()).toEqual({ token: 't1' });
        expect(spawns()).toHaveLength(0);
      } finally {
        await built.app.close();
      }
    });

    it('saves the first value offered as the secret, once, and then verifies with it', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const notion = webhookPreset('notion')!;
        const j = hook({ check: notion.check, handshake: notion.handshake });
        const url = `/api/webhooks/${j.id}`;
        expect((await post(url, JSON.stringify({ verification_token: 'tok-1' }))).json()).toEqual({
          status: 'handshake',
        });
        expect(built.jobs.get(j.id)!.trigger).toMatchObject({ secret: 'tok-1' });
        // Offered again, it is just an unsigned request now.
        expect((await post(url, JSON.stringify({ verification_token: 'tok-2' }))).statusCode).toBe(
          401,
        );
        expect(built.jobs.get(j.id)!.trigger).toMatchObject({ secret: 'tok-1' });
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

  describe('the shared URL', () => {
    const token = (name: string) => ({ type: 'token', from: { in: 'header', name } }) as const;

    it('fires every job whose check the request passes, on /shared and the old /todoist address', async () => {
      const { built, hook, spawns, post } = await setup();
      try {
        const a = hook({ check: token('x-k'), secret: 'A', shared: true });
        const b = hook({ check: token('x-k'), secret: 'B', shared: true });
        hook({ check: token('x-k'), secret: 'A' }); // not shared: never offered the request
        for (const url of ['/api/webhooks/shared', '/api/webhooks/todoist']) {
          const res = await post(url, '{}', { 'content-type': 'application/json', 'x-k': 'A' });
          expect(res.statusCode).toBe(200);
          expect(res.json().results.map((r: { jobId: string }) => r.jobId)).toEqual([a.id]);
        }
        const both = await post('/api/webhooks/shared', '{}', {
          'content-type': 'application/json',
          'x-k': 'B',
        });
        expect(both.json().results.map((r: { jobId: string }) => r.jobId)).toEqual([b.id]);
        expect(spawns()).toHaveLength(3);
      } finally {
        await built.app.close();
      }
    });

    it('rejects when no job accepts, keeping the reason on each job, and says so when none listens', async () => {
      const { built, hook, last, post } = await setup();
      try {
        expect((await post('/api/webhooks/shared', '{}')).statusCode).toBe(503);
        const a = hook({ check: token('x-k'), secret: 'A', shared: true });
        const res = await post('/api/webhooks/shared', '{}', {
          'content-type': 'application/json',
          'x-k': 'nope',
        });
        expect(res.statusCode).toBe(401);
        expect(last(a.id).rejected?.rejected).toEqual({ code: 'mismatch', field: 'x-k' });
      } finally {
        await built.app.close();
      }
    });

    it('is not offered to a job on the shared URL with no check', async () => {
      const { built, hook } = await setup();
      try {
        expect(() => hook({ check: NONE, shared: true })).toThrow(/needs a check/);
      } finally {
        await built.app.close();
      }
    });
  });

  describe('the last request', () => {
    it('keeps the latest received and the latest rejected, each overwritten', async () => {
      const { built, hook, last, post } = await setup();
      try {
        const j = hook({ check: webhookPreset('github')!.check, secret: 'k' });
        const url = `/api/webhooks/${j.id}`;
        const bad = await post(url, '{"n":1}', {
          'content-type': 'application/json',
          'x-hub-signature-256': 'sha256=00',
        });
        expect(bad.statusCode).toBe(401);
        await post(url, '{"n":2}', {
          'content-type': 'application/json',
          'x-hub-signature-256': 'sha256=11',
        });
        const rejected = last(j.id).rejected!;
        expect(rejected).toMatchObject({
          rejected: { code: 'mismatch', field: 'x-hub-signature-256' },
          body: '{"n":2}',
          signature: { received: '11', signedText: '{"n":2}' },
        });
        expect(last(j.id).received).toBeUndefined();
        const body = '{"n":3}';
        await post(url, body, {
          'content-type': 'application/json',
          'x-hub-signature-256': `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`,
        });
        expect(last(j.id).received).toMatchObject({ body, handled: 'fired' });
        expect(last(j.id).rejected?.body).toBe('{"n":2}');
      } finally {
        await built.app.close();
      }
    });
  });

  it('does not serve a job that is not a webhook, or one that does not exist', async () => {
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
