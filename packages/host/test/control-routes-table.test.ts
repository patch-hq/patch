// The key gate on every route buildControl registers.

import { describe, it, expect, vi } from 'vitest';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';

// Every route buildControl registers, read off fastify as each one is added.
const registered = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock('fastify', async (importOriginal) => {
  const real = await importOriginal<typeof import('fastify')>();
  const wrapped = ((options: object) => {
    const app = real.default(options);
    app.addHook('onRoute', (route) => {
      for (const method of ([] as string[]).concat(route.method)) {
        if (route.url !== '/healthz') registered.push([method, route.url.replace(/:\w+/g, 'x')]);
      }
    });
    return app;
  }) as unknown as typeof real.default;
  return { ...real, default: wrapped };
});

const KEY = 'local-secret';

describe('control route table', () => {
  it('refuses every registered route but /healthz without the key', async () => {
    const app = await buildControl(testControlDeps({ localKey: KEY }));
    try {
      expect(registered.length).toBeGreaterThan(80);
      for (const [method, url] of registered) {
        const res = await app.inject({ method: method as 'GET', url });
        expect([method, url, res.statusCode]).toEqual([method, url, 401]);
      }
      expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
