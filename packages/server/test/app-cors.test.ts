import { describe, it, expect } from 'vitest';
import { createServer } from '../src/http/create-server.js';

async function server() {
  const { app } = await createServer({ logger: false });
  app.get('/api/thing', async () => ({ ok: true }));
  app.get('/api/denied', async (_req, reply) => reply.code(401).send({ error: 'unauthenticated' }));
  await app.ready();
  return app;
}

describe('the desktop app calling the server from patch://app', () => {
  it('answers its preflight for an Authorization header', async () => {
    const app = await server();
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/thing',
      headers: {
        origin: 'patch://app',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('patch://app');
    expect(res.headers['access-control-allow-headers']).toBe('authorization,content-type');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    await app.close();
  });

  it('lets it read answers, including a refusal it must be able to see', async () => {
    const app = await server();
    for (const url of ['/api/thing', '/api/denied', '/api/nowhere']) {
      const res = await app.inject({ method: 'GET', url, headers: { origin: 'patch://app' } });
      expect(res.headers['access-control-allow-origin'], url).toBe('patch://app');
    }
    await app.close();
  });

  it('allows no other origin, and a same-origin call needs nothing', async () => {
    const app = await server();
    for (const origin of ['https://evil.example', 'patch://other', 'null']) {
      const res = await app.inject({ method: 'GET', url: '/api/thing', headers: { origin } });
      expect(res.headers['access-control-allow-origin'], origin).toBeUndefined();
    }
    const plain = await app.inject({ method: 'GET', url: '/api/thing' });
    expect(plain.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });
});
