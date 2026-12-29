// A page added to the server without a thought for its policy must still run no script.

import { describe, expect, it } from 'vitest';
import helmetPlugin from '@fastify/helmet';
import { createServer } from '../src/http/create-server.js';
import { PLAIN_PAGE_CSP } from '../src/http/page-policy.js';

describe('the policy of an HTML page the server answers with', () => {
  it('is the strict one unless the page states its own', async () => {
    const { app } = await createServer({ logger: false });
    app.get('/new-page', async (_req, reply) => reply.type('text/html').send('<p>words</p>'));
    app.get('/own', async (_req, reply) =>
      reply.type('text/html').header('content-security-policy', "script-src 'self'").send('own'),
    );
    app.get('/json', async () => ({ ok: true }));
    await app.register(async (scope) => {
      await scope.register(helmetPlugin, {
        contentSecurityPolicy: { useDefaults: false, directives: { 'default-src': ["'self'"] } },
      });
      scope.get('/helmet', async (_req, reply) => reply.type('text/html').send('helmet'));
    });
    const policy = async (url: string) =>
      (await app.inject(url)).headers['content-security-policy'];
    try {
      expect(await policy('/new-page')).toBe(PLAIN_PAGE_CSP);
      expect(await policy('/own')).toBe("script-src 'self'");
      expect(await policy('/helmet')).toBe("default-src 'self'");
      expect(await policy('/json')).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('leaves a reply that cannot be sent answered with an error', async () => {
    const { app } = await createServer({ logger: false });
    app.get('/bad', async (_req, reply) =>
      reply.type('application/octet-stream').send({ not: 'bytes' }),
    );
    try {
      expect((await app.inject('/bad')).statusCode).toBe(500);
    } finally {
      await app.close();
    }
  });
});
