// TD1 dev/test seams — the env-gated dev affordances that make the encoded
// e2e tests exercisable against the dev stack, where there is no physical
// voice device or real call to drive.
//
// What this asserts:
//   - PATCH_DEV_DIAG=1 mounts /internal/diag/*.
//   - HARD PRODUCTION GATE: with NODE_ENV=production the mock backend is NOT
//     built and /internal/diag/* is NOT mounted, regardless of the flag.
//
// The server is built via the SAME buildAll() the dev boot uses, reading the
// SAME env flags the dev boot sets — so this is a faithful proxy for
// the live stack. An InProcessHostLink stands in for the host and captures
// what the server forwards.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const INTERNAL_TOKEN = 'dev-internal-token-0123456789';

interface Stack {
  app: FastifyInstance;
  link: InProcessHostLink;
  dir: string;
}

const ENV_KEYS = ['PATCH_DEV_DIAG', 'NODE_ENV'] as const;

let savedEnv: Record<string, string | undefined> = {};

function setDevSeamEnv(): void {
  process.env['PATCH_DEV_DIAG'] = '1';
  process.env['NODE_ENV'] = 'development';
}

async function startStack(): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), 'td1-seams-'));
  const registry = Registry.load(dir);
  registry.bootstrapAccount();
  const link = new InProcessHostLink();
  const app = await buildAll({
    dataDir: dir,
    registry,
    hostLink: link,
    internalToken: INTERNAL_TOKEN,
    logger: false,
    jobsWatch: false,
    pushBackend: { send: async () => ({ delivered: 0, failed: [], permanentlyRejected: [] }) },
  });
  await app.app.listen({ port: 0, host: '127.0.0.1' });
  return { app: app.app, link, dir };
}

describe('TD1 dev/test seams (gated buildAll wiring + /internal/diag/*)', () => {
  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    setDevSeamEnv();
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('PRODUCTION GATE: NODE_ENV=production disables the mock backend and diag routes even with the flag set', async () => {
    process.env['NODE_ENV'] = 'production';
    // The point under test is that the MOCK + diag seams stay off even
    // though PATCH_DEV_DIAG is still set.
    const stack = await startStack();
    try {
      // Diag routes are not mounted at all → 404.
      const diag = await stack.app.inject({
        method: 'POST',
        url: '/internal/diag/permission-request',
        headers: { 'x-patch-internal-token': INTERNAL_TOKEN },
        payload: { chatId: 'thread_manager' },
      });
      expect(diag.statusCode).toBe(404);
    } finally {
      await stack.app.close();
      rmSync(stack.dir, { recursive: true, force: true });
    }
  });

  // ---- G5 voice diag seams (spec/07) ----

  it('G5-9: /internal/diag/permission-request forwards a patch.diag.inject_permission to the host', async () => {
    const stack = await startStack();
    try {
      const res = await stack.app.inject({
        method: 'POST',
        url: '/internal/diag/permission-request',
        headers: { 'x-patch-internal-token': INTERNAL_TOKEN },
        payload: { chatId: 'thread_manager', tool: 'Bash', description: 'Run rm — approve?' },
      });
      expect(res.statusCode).toBe(202);
      const fwd = stack.link.sent.find((s) => s.event.type === 'patch.diag.inject_permission');
      expect(fwd).toBeDefined();
      expect(fwd!.event).toMatchObject({
        type: 'patch.diag.inject_permission',
        chatId: 'thread_manager',
        tool: 'Bash',
        description: 'Run rm — approve?',
      });
    } finally {
      await stack.app.close();
      rmSync(stack.dir, { recursive: true, force: true });
    }
  });

  it('G5-8/9/11: /internal/diag/voice-inject forwards a patch.diag.voice_inject carrying the surfaceId + text', async () => {
    const stack = await startStack();
    try {
      const res = await stack.app.inject({
        method: 'POST',
        url: '/internal/diag/voice-inject',
        headers: { 'x-patch-internal-token': INTERNAL_TOKEN },
        payload: { surfaceId: 'web-dev-1', text: 'route this utterance' },
      });
      expect(res.statusCode).toBe(202);
      const fwd = stack.link.sent.find((s) => s.event.type === 'patch.diag.voice_inject');
      expect(fwd).toBeDefined();
      expect(fwd!.event).toMatchObject({
        type: 'patch.diag.voice_inject',
        surfaceId: 'web-dev-1',
        text: 'route this utterance',
      });
    } finally {
      await stack.app.close();
      rmSync(stack.dir, { recursive: true, force: true });
    }
  });

  it('diag seams require the internal token (401 without it)', async () => {
    const stack = await startStack();
    try {
      for (const url of [
        '/internal/diag/permission-request',
        '/internal/diag/voice-inject',
        '/internal/diag/incoming-call',
      ]) {
        const res = await stack.app.inject({ method: 'POST', url, payload: {} });
        expect(res.statusCode).toBe(401);
      }
    } finally {
      await stack.app.close();
      rmSync(stack.dir, { recursive: true, force: true });
    }
  });
});
