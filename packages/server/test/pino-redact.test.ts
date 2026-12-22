// What the server's log may hold: pino's redact paths remove credentials, and
// a request is logged as its method and matched route, never its URL.

import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import pino from 'pino';
import { createServer } from '../src/http/create-server.js';
import { PINO_REDACT_PATHS } from '../src/logging.js';

function captureLines(): { stream: Writable; lines: string[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _enc, cb): void {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { stream, lines };
}

describe('pino redaction', () => {
  it('removes credential, token, and authorization-header values', () => {
    const { stream, lines } = captureLines();
    const log = pino(
      { redact: { paths: PINO_REDACT_PATHS, remove: true }, base: undefined },
      stream,
    );
    log.info(
      {
        req: {
          headers: { authorization: 'Bearer secretvalue', 'x-patch-local-admin': 'adminvalue' },
        },
        credential: 'secret-cred',
        token: 'abc123',
        internalToken: 'shhh',
      },
      'hi',
    );
    const out = lines.join('');
    expect(out).not.toContain('secretvalue');
    expect(out).not.toContain('adminvalue');
    expect(out).not.toContain('secret-cred');
    expect(out).not.toContain('abc123');
    expect(out).not.toContain('shhh');
    expect(out).toContain('"msg":"hi"');
  });

  it('removes notification-channel secrets (group 12 LOW-1)', () => {
    const { stream, lines } = captureLines();
    const log = pino(
      { redact: { paths: PINO_REDACT_PATHS, remove: true }, base: undefined },
      stream,
    );
    log.info(
      {
        pushToken: 'expo-XXX-secret',
        nested: {
          pushToken: 'expo-YYY-secret',
        },
      },
      'hi',
    );
    const out = lines.join('');
    expect(out).not.toContain('expo-XXX-secret');
    expect(out).not.toContain('expo-YYY-secret');
  });
});

describe('request log', () => {
  it('records the method, matched route and status, never the URL', async () => {
    const { stream, lines } = captureLines();
    const { app } = await createServer({ logger: { level: 'info', stream } });
    app.get('/signin/:id/state', async () => ({}));
    app.post('/api/webhooks/:id', async () => ({}));
    await app.inject({ method: 'GET', url: '/signin/sign-in-one/state?secret=query-secret' });
    await app.inject({ method: 'POST', url: '/api/webhooks/address-one' });
    await app.inject({ method: 'GET', url: '/nowhere/path-secret?token=query-token' });
    await app.close();

    const out = lines.join('');
    for (const secret of [
      'sign-in-one',
      'query-secret',
      'address-one',
      'path-secret',
      'query-token',
    ])
      expect(out).not.toContain(secret);
    const logged = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(logged.filter((l) => l.req).map((l) => l.req)).toEqual([
      { method: 'GET', route: '/signin/:id/state' },
      { method: 'POST', route: '/api/webhooks/:id' },
      { method: 'GET', route: '<unmatched>' },
    ]);
    expect(logged.filter((l) => l.res).map((l) => l.res)).toEqual([
      { statusCode: 200 },
      { statusCode: 200 },
      { statusCode: 404 },
    ]);
  });
});
