// Every check type, and every preset against a real-format request.
// Fixtures: test/fixtures/webhook-presets.json (published vectors where the
// provider publishes one, otherwise built from its documented algorithm).

import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WEBHOOK_PRESETS, webhookPreset, type WebhookCheck } from '@patch/wire/jobs';
import { proofHeaders, refusedUnread, verifyCheck } from '../src/jobs/webhook/check.js';
import type { WebhookRequest } from '../src/jobs/webhook/source.js';

interface Fixture {
  preset: string;
  provenance: 'published' | 'constructed';
  secret: string;
  method: string;
  body: string;
  contentType: string;
  headers: Record<string, string>;
  nowMs: number;
}
const FIXTURES = JSON.parse(
  readFileSync(new URL('./fixtures/webhook-presets.json', import.meta.url), 'utf8'),
) as Fixture[];

function requestOf(
  f: Pick<Fixture, 'method' | 'body' | 'contentType' | 'headers'>,
): WebhookRequest {
  const body: unknown = f.contentType.includes('json')
    ? JSON.parse(f.body)
    : f.contentType.includes('x-www-form-urlencoded')
      ? Object.fromEntries(new URLSearchParams(f.body))
      : f.body;
  return {
    method: f.method,
    url: 'https://patch.example/api/webhooks/j_x',
    headers: { 'content-type': f.contentType, ...f.headers },
    query: {},
    body,
    raw: Buffer.from(f.body),
  };
}

describe('presets', () => {
  it('has a fixture for every preset', () => {
    expect(FIXTURES.map((f) => f.preset).sort()).toEqual(WEBHOOK_PRESETS.map((p) => p.id).sort());
  });

  for (const f of FIXTURES) {
    describe(`${f.preset} (${f.provenance} fixture)`, () => {
      const check = webhookPreset(f.preset)!.check;

      it('accepts the genuine request', () => {
        expect(verifyCheck(check, f.secret, requestOf(f), f.nowMs)).toEqual({ ok: true });
      });

      it('refuses a body changed by one byte', () => {
        if (check.type === 'token') return; // a token does not cover the body
        const changed = { ...f, body: `${f.body.slice(0, -1)}${f.body.endsWith('x') ? 'y' : 'x'}` };
        const req = { ...requestOf({ ...f, body: f.body }), raw: Buffer.from(changed.body) };
        expect(verifyCheck(check, f.secret, req, f.nowMs).ok).toBe(false);
      });

      it('refuses the wrong secret and a missing secret', () => {
        expect(verifyCheck(check, `${f.secret.slice(0, -4)}abcd`, requestOf(f), f.nowMs).ok).toBe(
          false,
        );
        expect(verifyCheck(check, undefined, requestOf(f), f.nowMs)).toMatchObject({
          rejection: { code: 'no-secret' },
        });
      });

      it('refuses a request without its proof header', () => {
        const [proof] = proofHeaders(check);
        const headers = { ...f.headers };
        delete headers[proof as string];
        const verdict = verifyCheck(check, f.secret, requestOf({ ...f, headers }), f.nowMs);
        expect(verdict).toMatchObject({ ok: false, rejection: { code: 'missing' } });
      });

      it('never lists the proof headers as readable', () => {
        expect(proofHeaders(check)).toEqual(expect.arrayContaining(['authorization', 'cookie']));
      });
    });
  }

  it('refuses a stale timestamp even when the signature is right', () => {
    for (const f of FIXTURES) {
      const check = webhookPreset(f.preset)!.check;
      if (check.type !== 'signature' || !check.timestamp || !check.tolerance) continue;
      const late = f.nowMs + (check.tolerance + 1) * 1000;
      expect(verifyCheck(check, f.secret, requestOf(f), late), f.preset).toMatchObject({
        ok: false,
        rejection: { code: 'stale' },
      });
      const inTime = f.nowMs + (check.tolerance - 1) * 1000;
      expect(verifyCheck(check, f.secret, requestOf(f), inTime).ok, f.preset).toBe(true);
    }
  });

  it('Stripe ignores unsigned v0 entries and any entry order', () => {
    const f = FIXTURES.find((x) => x.preset === 'stripe')!;
    const header = f.headers['stripe-signature'] as string;
    const reordered = header.split(',').reverse().join(',');
    const req = requestOf({ ...f, headers: { 'stripe-signature': reordered } });
    expect(verifyCheck(webhookPreset('stripe')!.check, f.secret, req, f.nowMs).ok).toBe(true);
  });

  it('Standard Webhooks accepts when any of several listed signatures matches', () => {
    const f = FIXTURES.find((x) => x.preset === 'standardwebhooks')!;
    const check = webhookPreset('standardwebhooks')!.check;
    const only = f.headers['webhook-signature']!.split(' ')[1] as string;
    const req = requestOf({
      ...f,
      headers: { ...f.headers, 'webhook-signature': `v1,AAAA ${only}` },
    });
    expect(verifyCheck(check, f.secret, req, f.nowMs).ok).toBe(true);
    const none = requestOf({
      ...f,
      headers: { ...f.headers, 'webhook-signature': 'v1,AAAA v1,BBBB' },
    });
    expect(verifyCheck(check, f.secret, none, f.nowMs)).toMatchObject({
      rejection: { code: 'mismatch' },
    });
  });
});

describe('what is refused before its body is read', () => {
  const check: WebhookCheck = {
    type: 'signature',
    header: 'x-sig',
    hash: 'sha256',
    encoding: 'hex',
    content: '{id}.{timestamp}.{body}',
    id: { in: 'header', name: 'x-id' },
    timestamp: { source: { in: 'header', name: 'x-at' }, unit: 'seconds' },
    tolerance: 300,
  };
  const code = (headers: Record<string, string>, over: object = {}, secrets = ['k']) => {
    const req = requestOf({ method: 'POST', body: '', contentType: 'text/plain', headers });
    const address = { id: 'a', name: 'a', check, ...over } as never;
    return refusedUnread(address, secrets, req, 1_000_000_000)?.rejection.code;
  };
  const good = { 'x-sig': 'ab', 'x-id': '1', 'x-at': '1000000' };

  it('one with no id, no time, a time that is not one, or an old one', () => {
    expect(code(good)).toBeUndefined();
    expect(code({ 'x-sig': 'ab', 'x-at': '1000000' })).toBe('missing');
    expect(code({ 'x-sig': 'ab', 'x-id': '1' })).toBe('missing');
    expect(code({ ...good, 'x-at': 'now' })).toBe('malformed');
    expect(code({ ...good, 'x-at': '999000' })).toBe('stale');
  });

  it('one for an address with no secret, unless it is waiting to be sent it', () => {
    expect(code(good, {}, [])).toBe('no-secret');
    const handshake = { type: 'saveSecret' };
    expect(code(good, { handshake, handshakeUntil: 1_000_000_001 }, [])).toBeUndefined();
    expect(code(good, { handshake, handshakeUntil: 1_000_000_000 }, [])).toBe('handshake-closed');
  });
});

describe('check types', () => {
  const base = { method: 'POST', body: '{"a":1}', contentType: 'application/json' };
  const req = (
    headers: Record<string, string>,
    extra: Partial<WebhookRequest> = {},
  ): WebhookRequest => ({
    ...requestOf({ ...base, headers }),
    ...extra,
  });

  it('none accepts anything, with or without a secret', () => {
    expect(verifyCheck({ type: 'none' }, undefined, req({}), 0)).toEqual({ ok: true });
  });

  describe('token', () => {
    const header: WebhookCheck = { type: 'token', from: { in: 'header', name: 'X-Token' } };
    it('matches a header, a query value and a body field', () => {
      expect(verifyCheck(header, 's', req({ 'x-token': 's' }), 0).ok).toBe(true);
      const query: WebhookCheck = { type: 'token', from: { in: 'query', name: 'k' } };
      expect(verifyCheck(query, 's', req({}, { query: { k: 's' } }), 0).ok).toBe(true);
      const body: WebhookCheck = { type: 'token', from: { in: 'body', name: 'auth.key' } };
      const b = req({}, { body: { auth: { key: 's' } } });
      expect(verifyCheck(body, 's', b, 0).ok).toBe(true);
      expect(verifyCheck(body, 'other', b, 0)).toMatchObject({ rejection: { code: 'mismatch' } });
    });
    it('strips a prefix, case-insensitively, and refuses a value without it', () => {
      const bearer: WebhookCheck = {
        ...header,
        from: { in: 'header', name: 'authorization' },
        prefix: 'Bearer ',
      };
      expect(verifyCheck(bearer, 's', req({ authorization: 'bearer s' }), 0).ok).toBe(true);
      expect(verifyCheck(bearer, 's', req({ authorization: 's' }), 0)).toMatchObject({
        rejection: { code: 'malformed' },
      });
    });
    it('refuses a missing, empty, wrong or longer token', () => {
      expect(verifyCheck(header, 's', req({}), 0)).toMatchObject({
        rejection: { code: 'missing' },
      });
      expect(verifyCheck(header, 's', req({ 'x-token': '' }), 0).ok).toBe(false);
      expect(verifyCheck(header, 's', req({ 'x-token': 'sx' }), 0).ok).toBe(false);
    });
  });

  describe('signature', () => {
    const sig = (alg: string, enc: 'hex' | 'base64', text: string, key = 'k'): string =>
      createHmac(alg, key).update(text).digest(enc);

    it.each([
      ['sha1', 'hex'],
      ['sha256', 'base64'],
      ['sha512', 'hex'],
      ['sha512', 'base64'],
    ] as const)('%s / %s over the raw body', (hash, encoding) => {
      const check: WebhookCheck = { type: 'signature', header: 'x-sig', hash, encoding };
      const r = req({ 'x-sig': sig(hash, encoding, base.body) });
      expect(verifyCheck(check, 'k', r, 0).ok).toBe(true);
      expect(verifyCheck(check, 'other', r, 0)).toMatchObject({ rejection: { code: 'mismatch' } });
    });

    it('signs the template: body, timestamp, id, url and method', () => {
      const check: WebhookCheck = {
        type: 'signature',
        header: 'x-sig',
        hash: 'sha256',
        encoding: 'hex',
        content: '{method}|{url}|{id}|{timestamp}|{body}',
        id: { in: 'header', name: 'x-id' },
        timestamp: { source: { in: 'query', name: 'ts' }, unit: 'milliseconds' },
        tolerance: 10,
      };
      const text = `POST|https://patch.example/api/webhooks/j_x|i1|5000|${base.body}`;
      const r = req(
        { 'x-sig': sig('sha256', 'hex', text), 'x-id': 'i1' },
        { query: { ts: '5000' } },
      );
      expect(verifyCheck(check, 'k', r, 5000).ok).toBe(true);
      expect(verifyCheck(check, 'k', r, 5000 + 11_000)).toMatchObject({
        rejection: { code: 'stale' },
      });
    });

    it('does not re-read braces inside the body', () => {
      const body = '{id} {timestamp}';
      const check: WebhookCheck = {
        type: 'signature',
        header: 'x-sig',
        hash: 'sha1',
        encoding: 'hex',
        content: 'x:{body}',
      };
      const r = { ...req({ 'x-sig': sig('sha1', 'hex', `x:${body}`) }), raw: Buffer.from(body) };
      expect(verifyCheck(check, 'k', r, 0).ok).toBe(true);
    });

    it('refuses noise that merely decodes to the right bytes', () => {
      const check: WebhookCheck = {
        type: 'signature',
        header: 'x-sig',
        hash: 'sha256',
        encoding: 'base64',
      };
      const good = sig('sha256', 'base64', base.body);
      expect(verifyCheck(check, 'k', req({ 'x-sig': `!${good}` }), 0).ok).toBe(false);
      expect(verifyCheck(check, 'k', req({ 'x-sig': good.replace('=', '') }), 0).ok).toBe(false);
    });

    it('reports the received signature and the signed text on a mismatch, never the valid one', () => {
      const check: WebhookCheck = {
        type: 'signature',
        header: 'x-sig',
        hash: 'sha256',
        encoding: 'hex',
        prefix: 'sha256=',
      };
      const verdict = verifyCheck(check, 'k', req({ 'x-sig': 'sha256=00' }), 0);
      expect(verdict).toMatchObject({
        ok: false,
        signature: { received: '00', signedText: base.body },
      });
      expect(JSON.stringify(verdict)).not.toContain(sig('sha256', 'hex', base.body));
    });

    it('refuses a missing timestamp, id or a non-numeric timestamp', () => {
      const check: WebhookCheck = {
        type: 'signature',
        header: 'x-sig',
        hash: 'sha256',
        encoding: 'hex',
        timestamp: { source: { in: 'header', name: 'x-ts' }, unit: 'seconds' },
        id: { in: 'header', name: 'x-id' },
      };
      expect(verifyCheck(check, 'k', req({ 'x-sig': 'aa', 'x-id': 'i' }), 0)).toMatchObject({
        rejection: { code: 'missing', field: 'x-ts' },
      });
      expect(
        verifyCheck(check, 'k', req({ 'x-sig': 'aa', 'x-ts': 'soon', 'x-id': 'i' }), 0),
      ).toMatchObject({
        rejection: { code: 'malformed' },
      });
      expect(verifyCheck(check, 'k', req({ 'x-sig': 'aa', 'x-ts': '1' }), 0)).toMatchObject({
        rejection: { code: 'missing', field: 'x-id' },
      });
    });

    it('turns a base64 secret into its bytes, after removing the prefix', () => {
      const key = Buffer.from('raw-key-bytes');
      const check: WebhookCheck = {
        type: 'signature',
        header: 'x-sig',
        hash: 'sha256',
        encoding: 'hex',
        secretFormat: { encoding: 'base64', strip: 'pre_' },
      };
      const r = req({ 'x-sig': createHmac('sha256', key).update(base.body).digest('hex') });
      expect(verifyCheck(check, `pre_${key.toString('base64')}`, r, 0).ok).toBe(true);
      expect(verifyCheck(check, key.toString('base64'), r, 0).ok).toBe(true);
    });
  });
});
