// Every control route says what an agent may do with it (spec/02 § Control IPC).

import { request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostHealthz } from '@patch/wire/control';
import { createRouteKit, open, requireStances, serverDecides } from '../src/control/kit.js';
import { RateLimiter } from '../src/rate-limit.js';
import { testGate } from './helpers/gate.js';

let app: FastifyInstance | undefined;
afterEach(async () => app?.close());

const limiter = new RateLimiter({ windowMs: 60_000, max: 60 });
const restriction = () => ({
  restrictedNow: () => false,
  forRestrictedCaller: <T>(_chatId: string, answer: () => Promise<T>) => answer(),
});
const isAttended = () => true;
const health = () => ({ ok: true }) as never;

describe('a route with no stance', () => {
  it('fails start-up, registered on the app itself', () => {
    const a = (app = Fastify());
    requireStances(a);
    expect(() => a.get('/quiet', async () => 'x')).toThrow(
      '/quiet says nothing about what an agent may do',
    );
  });

  it('does not compile, registered through the kit', () => {
    const a = (app = Fastify());
    const kit = createRouteKit({ limiter, restriction, isAttended, gate: testGate() });
    kit.route(a, hostHealthz, open(health));
    // @ts-expect-error a bare handler states nothing
    const unstated = () => kit.route(Fastify(), hostHealthz, health);
    expect(unstated).toBeTypeOf('function');
  });
});

describe('a caller that hangs up', () => {
  it('is known to have left by the time the person answers', async () => {
    const a = (app = Fastify());
    a.decorateRequest('controlCaller', undefined);
    a.addHook('onRequest', async (req) => {
      req.controlCaller = { kind: 'chat', chatId: 'c1' };
    });
    let left: AbortSignal | undefined;
    const kit = createRouteKit({
      limiter,
      restriction,
      isAttended,
      gate: {
        ...testGate(),
        withApproval: (_chatId, _attempt, options) => {
          left = options?.left;
          return new Promise(() => undefined);
        },
      },
    });
    kit.route(
      a,
      hostHealthz,
      serverDecides(({ attempt }) => attempt(async () => health())),
    );
    const socketPath = join(mkdtempSync(join(tmpdir(), 'patch-hangup-')), 's.sock');
    await a.listen({ path: socketPath });
    const req = request({ socketPath, path: '/healthz' });
    req.on('error', () => undefined);
    req.end();
    await vi.waitFor(() => expect(left).toBeDefined());
    expect(left!.aborted).toBe(false);
    req.destroy();
    await vi.waitFor(() => expect(left!.aborted).toBe(true));
  });
});
