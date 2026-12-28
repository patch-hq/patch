// `patch_spawn` resolves on the named host's own answer, relayed by the server
// (spec/03 § Cross-chat tools), whichever host that is.
//
// The defect this guards: the tool returned the instant the `patch.spawn` frame
// left this host, so a host that refused the spawn — "has never read a model
// catalogue, so it has no last-used model" — created nothing while the calling
// agent was told it had succeeded. Every case here asserts the tool call ends in
// the real outcome.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { RemoteSpawnError } from '../src/control/errors.js';
import { testGate } from './helpers/gate.js';
import { testControlDeps, chatAuth } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const LOCAL_KEY = 'local-secret';
const silent = pino({ level: 'silent' });

/** A host with the calling chat `mgr` on it, in `folder` and in the widest mode. */
async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-xhost-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-xhost-folder-')));
  const events: WireEvent[] = [];
  let spawned = 0;
  const daemon = new Daemon({
    hostId: 'host-a',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => (spawned++ === 0 ? 'mgr' : `chat-${spawned}`),
  });
  await daemon.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
  return { daemon, jobs: new MemoryJobsStore({ now: () => 1_700_000_000_000 }), folder };
}

describe('/internal/spawn — cross-host', () => {
  it('returns the chat the TARGET host created, not a bare "remote"', async () => {
    const { daemon, jobs, folder } = await setup();
    const calls: unknown[] = [];
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async (req) => {
          calls.push(req);
          return { chatId: 'chat-on-b' };
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b', prompt: 'go' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        host: 'host-b',
        chatId: 'chat-on-b',
        link: 'patch://chats/chat-on-b',
      });
      expect(calls[0]).toMatchObject({
        host: 'host-b',
        sourceChatId: 'mgr',
        folder,
        prompt: 'go',
      });
    } finally {
      await app.close();
    }
  });

  it('passes the named model through', async () => {
    const { daemon, jobs, folder } = await setup();
    const calls: Array<{ model?: string }> = [];
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async (req) => {
          calls.push(req);
          return { chatId: 'c' };
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b', model: 'claude-opus-5' },
      });
      expect(res.statusCode).toBe(200);
      expect(calls[0]?.model).toBe('claude-opus-5');
    } finally {
      await app.close();
    }
  });

  it('turns an unexpected relay failure into a 502, never a success', async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async () => {
          throw new Error('the link exploded');
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b' },
      });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ error: 'sdk_error', message: 'the link exploded' });
    } finally {
      await app.close();
    }
  });

  it('reports a non-Error rejection rather than swallowing it', async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw 'relay blew up with a string';
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b' },
      });
      expect(res.statusCode).toBe(502);
      expect(res.json().message).toBe('relay blew up with a string');
    } finally {
      await app.close();
    }
  });

  it('fails the tool call when the target REFUSED, naming the host and the reason', async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async () => {
          throw new RemoteSpawnError(
            'no_model_catalogue',
            'patch_spawn: host host-logged-out refused: host host-logged-out has never read a model catalogue',
          );
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-logged-out' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('no_model_catalogue');
      expect(res.json().message).toContain('host-logged-out');
      expect(res.json().message).toContain('model catalogue');
    } finally {
      await app.close();
    }
  });

  it('maps a target folder refusal to 404, so the agent fixes the folder not the model', async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async () => {
          throw new RemoteSpawnError(
            'folder_not_found',
            'patch_spawn: host host-b refused: no such folder',
          );
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe('folder_not_found');
    } finally {
      await app.close();
    }
  });

  it('a TIMEOUT is a loud failure naming the host, never a silent success', async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async () => {
          throw new RemoteSpawnError(
            'sdk_error',
            'patch_spawn: host host-b did not answer within 30s; the chat may or may not have been created there',
          );
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b' },
      });
      expect(res.statusCode).toBe(502);
      expect(res.json().message).toContain('host-b');
      expect(res.json().message).toContain('did not answer');
    } finally {
      await app.close();
    }
  });

  it('an offline host is refused inside the turn, as the server says', async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        gate: testGate('approve'),
        spawnViaServer: async () => {
          throw new RemoteSpawnError('host_not_registered', 'patch_spawn: host host-b is offline');
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: { folder, host: 'host-b' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('host_not_registered');
    } finally {
      await app.close();
    }
  });

  it("a spawn naming no host goes through the server to the caller's own host, goal and all", async () => {
    const { daemon, jobs, folder } = await setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth('mgr'),
        payload: {
          folder,
          name: 'Side job',
          goal: 'tests pass',
        },
      });
      expect(res.statusCode).toBe(200);
      const { chatId, host } = res.json();
      expect(host).toBe('host-a');
      expect(daemon.chatState.get(chatId)).toMatchObject({
        name: 'Side job',
        goalSet: { goals: [{ title: 'tests pass' }] },
        spawnedByChatId: 'mgr',
      });
    } finally {
      await app.close();
    }
  });
});
