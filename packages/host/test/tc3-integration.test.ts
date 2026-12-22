// TC3 integration — host-side notification layer
// against a RUNNING host control service.
//
// This is NOT app.inject. It boots the real `buildControl` Fastify app and has
// it LISTEN on a real Unix domain socket (the same `app.listen({ path })` the
// production host uses), then drives it with the real `udsRequest` client —
// the exact HTTP-over-UDS transport the patch-tools-server MCP child uses to
// reach the host. The speakers cascade (`resolveSpeakers`) is wired exactly as
// index.ts wires it, exercised end-to-end under a temp daemon-cwd.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { udsRequest } from '../src/mcp.js';
import { ensureSpecialThread } from '../src/specialThreads.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

// The socket is gated as a whole (spec/02 § Control IPC); the MCP child
// presents the host's local key as a Bearer on every call.
const LOCAL_KEY = 'test-local-key';

const silent = pino({ level: 'silent' });

interface HostStack {
  app: FastifyInstance;
  socketPath: string;
  cwd: string;
  daemon: Daemon;
  upstream: WireEvent[];
  spawnChat: (folder: string) => Promise<string>;
  capturedPrompts: string[];
  close: () => Promise<void>;
}

let tmpRoots: string[] = [];
function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(d);
  return d;
}

// Boot a real host control server on a real UDS socket, wired exactly like
// index.ts.
async function startHost(): Promise<HostStack> {
  const home = mkTmp('tc3d-home-');
  const cwd = mkTmp('tc3d-cwd-');
  const sockDir = mkTmp('tc3d-sock-');
  const socketPath = join(sockDir, 'host.sock');

  const upstream: WireEvent[] = [];
  const capturedPrompts: string[] = [];

  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions({
      run: async function* (opts: { prompt: string }) {
        capturedPrompts.push(opts.prompt);
        yield { type: 'assistant', content: 'ok', sessionId: 'S1' };
        yield { type: 'result', sessionId: 'S1' };
      },
    }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => upstream.push(e),
    logger: silent,
    now: () => Date.now(),
  });
  daemon.startup.hydrate();
  ensureSpecialThread(
    {
      patchHome: cwd,
      metaStore,
      chatState: daemon.chatState,
      now: () => Date.now(),
      logger: silent,
      permissionModeDefault: 'auto',
    },
    'thread_manager',
  );

  const jobs = new MemoryJobsStore({ now: () => Date.now() });

  const app = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon,
      jobs,
      emitWire: (e) => upstream.push(e),
    }),
  );

  await app.listen({ path: socketPath });

  return {
    app,
    socketPath,
    cwd,
    daemon,
    upstream,
    capturedPrompts,
    spawnChat: (folder: string) => daemon.spawner.spawn({ folder }),
    close: async () => {
      await app.close();
    },
  };
}

beforeEach(() => {
  tmpRoots = [];
});
afterEach(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

describe('TC3 [test-runner] notify wire emission over real UDS', () => {
  it('B5a speakers notify emits a notify wire event, and creates no speakers folder', async () => {
    const s = await startHost();
    const folder = mkTmp('tc3d-folder-');
    const chatId = await s.spawnChat(folder);
    try {
      await udsRequest(s.socketPath, {
        localKey: LOCAL_KEY,
        method: 'POST',
        path: '/internal/notify',
        body: { channel: 'speakers', message: 'bus delayed', callerChatId: chatId },
      });
      const notify = s.upstream.find((e) => e.type === 'notify');
      expect(notify).toMatchObject({ type: 'notify', channel: 'speakers', message: 'bus delayed' });
      expect(existsSync(join(s.cwd, 'threads', 'speakers'))).toBe(false);
    } finally {
      await s.close();
    }
  });

  it('B13 unknown caller chat → 404', async () => {
    const s = await startHost();
    try {
      await expect(
        udsRequest(s.socketPath, {
          localKey: LOCAL_KEY,
          method: 'POST',
          path: '/internal/notify',
          body: { channel: 'push', message: 'x', callerChatId: 'does-not-exist' },
        }),
      ).rejects.toThrow(/404/);
    } finally {
      await s.close();
    }
  });
});

describe('TC3 [test-runner] patch_call over real UDS', () => {
  it('B7a patch_call emits a patch.call wire event for the caller chat', async () => {
    const s = await startHost();
    const folder = mkTmp('tc3d-folder-');
    const chatId = await s.spawnChat(folder);
    try {
      await udsRequest(s.socketPath, {
        localKey: LOCAL_KEY,
        method: 'POST',
        path: '/internal/call',
        body: { callerChatId: chatId, message: 'need a decision' },
      });
      const call = s.upstream.find((e) => e.type === 'patch.call');
      expect(call).toMatchObject({ type: 'patch.call', chatId, message: 'need a decision' });
    } finally {
      await s.close();
    }
  });
});

describe('TC3 [test-runner] special-thread first turn after a host RESTART (real UDS)', () => {
  // The reviewer hit `claude_session_missing` because a special thread persists
  // in meta.json across a host restart but may receive its very FIRST user
  // turn only after the restart — at which point it is hydrated-from-disk with
  // claudeSessionId=undefined and nextSeq=0. With the F1 fix, a chat that never
  // emitted an event (nextSeq=0) starts fresh instead of being refused.
  it('B18 hydrated-from-disk thread_manager with nextSeq=0 completes its first turn and routes a reply', async () => {
    const home = mkTmp('tc3d-home-');
    const cwd = mkTmp('tc3d-cwd-');
    const sockDir = mkTmp('tc3d-sock-');
    const socketPath = join(sockDir, 'host.sock');
    const metaStore = createMetaStore(home);
    const capturedPrompts: string[] = [];
    const upstream: WireEvent[] = [];

    // Pre-seed meta.json exactly as a prior boot's ensureSpecialThread would
    // have written it: a special thread that never had a turn.
    metaStore.write({
      chatId: 'thread_manager',
      // ~/.patch/threads/<name> — resolved from the host user's HOME, which is
      // what `cwd` stands in for here (it is passed as the patch home below).
      folder: join(cwd, 'threads', 'manager'),
      name: 'manager',
      nextSeq: 0,
      pinned: false,
      pinnedAt: null,
      status: 'active',
      archivedAt: null,
      createdAt: 1,
      updatedAt: 2,
    });

    const daemon = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: withSessions({
        run: async function* (opts: { prompt: string }) {
          capturedPrompts.push(opts.prompt);
          yield { type: 'assistant', content: 'got it', sessionId: 'sess-tg-1' };
          yield { type: 'result', sessionId: 'sess-tg-1' };
        },
      }),
      ...withAvailability(fakeAccountService()),
      emit: (e) => upstream.push(e),
      logger: silent,
      now: () => Date.now(),
    });
    // RESTART path: hydrate marks thread_manager as hydrated-from-disk.
    daemon.startup.hydrate();
    ensureSpecialThread(
      {
        patchHome: cwd,
        metaStore,
        chatState: daemon.chatState,
        now: () => Date.now(),
        logger: silent,
        permissionModeDefault: 'auto',
      },
      'thread_manager',
    );
    const jobs = new MemoryJobsStore({ now: () => Date.now() });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    await app.listen({ path: socketPath });

    try {
      // First user turn arrives on a thread that has never run. It must NOT be
      // refused with claude_session_missing.
      await daemon.intake.sendInput({
        chatId: 'thread_manager',
        message: 'hello from the manager',
        localId: 'first-turn-1',
      });
      await new Promise((r) => setTimeout(r, 20));

      // The SDK was invoked (turn ran) and produced a reply.
      expect(capturedPrompts.at(-1)).toContain('hello from the manager');
      const state = daemon.chatState.get('thread_manager');
      expect(state?.activity).toBe('idle');
      expect(state?.sessionId).toBe('sess-tg-1');

      // No claude_session_missing error was emitted.
      const err = upstream.find((e) => e.type === 'chat.error');
      expect(err).toBeUndefined();

      // The assistant reply is on the wire (the daemon-enforced direct reply
      // routes it back to the speakers channel downstream of this event).
      const reply = upstream.find((e) => e.type === 'chat.message' && e.role === 'assistant') as
        | { content: string }
        | undefined;
      expect(reply?.content).toBe('got it');
    } finally {
      await app.close();
    }
  });
});
