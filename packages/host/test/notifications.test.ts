// Group 11 — host side: special-thread bootstrap,
// patch_notify + patch_call UDS endpoints.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { ensureSpecialThread, specialThreadFolder } from '../src/specialThreads.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

// The control socket is gated as a whole (spec/02 § Control IPC): every
// route but /healthz needs the host's local key.
const LOCAL_KEY = 'local-secret';
const AUTH = { authorization: `Bearer ${LOCAL_KEY}` };

const silent = pino({ level: 'silent' });

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-notif-home-'));
  const cwd = mkdtempSync(join(tmpdir(), 'patch-notif-cwd-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-notif-folder-'));
  mkdirSync(folder, { recursive: true });
  const sdk = createMockSdkBackend();
  const events: WireEvent[] = [];
  const upstream: WireEvent[] = [];
  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
  });
  const jobs = new MemoryJobsStore({ now: () => 1_700_000_000_000 });
  return { home, cwd, folder, sdk, events, upstream, metaStore, daemon, jobs };
}

describe('special threads — bootstrap', () => {
  it('creates folders + empty CLAUDE.md + chat_state entries on first run', () => {
    const { cwd, metaStore, daemon } = setup();
    ensureSpecialThread(
      {
        patchHome: cwd,
        metaStore,
        chatState: daemon.chatState,
        now: () => 1_700_000_000_000,
        logger: silent,
        permissionModeDefault: 'auto',
      },
      'thread_manager',
    );
    for (const id of ['thread_manager']) {
      const folder = specialThreadFolder(cwd, id as 'thread_manager');
      expect(existsSync(folder)).toBe(true);
      const claude = join(folder, 'CLAUDE.md');
      expect(existsSync(claude)).toBe(true);
      expect(readFileSync(claude, 'utf8')).toBe('');
      expect(daemon.chatState.has(id)).toBe(true);
    }
    // Manager is pinned by default.
    expect(daemon.chatState.get('thread_manager')?.pinned).toBe(true);
  });

  it('is idempotent — re-running does not overwrite a user-edited CLAUDE.md', () => {
    const { cwd, metaStore, daemon } = setup();
    ensureSpecialThread(
      {
        patchHome: cwd,
        metaStore,
        chatState: daemon.chatState,
        now: () => 1_700_000_000_000,
        logger: silent,
        permissionModeDefault: 'auto',
      },
      'thread_manager',
    );
    const claude = join(specialThreadFolder(cwd, 'thread_manager'), 'CLAUDE.md');
    writeFileSync(claude, '# user content', 'utf8');
    ensureSpecialThread(
      {
        patchHome: cwd,
        metaStore,
        chatState: daemon.chatState,
        now: () => 1_700_000_000_000,
        logger: silent,
        permissionModeDefault: 'auto',
      },
      'thread_manager',
    );
    expect(readFileSync(claude, 'utf8')).toBe('# user content');
  });
});

describe('UDS /internal/notify', () => {
  it('emits a notify wire event when caller chat exists', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/notify',
        headers: AUTH,
        payload: { channel: 'speakers', message: 'bus delayed', callerChatId: chatId },
      });
      expect(res.statusCode).toBe(200);
      const notify = upstream.find((e) => e.type === 'notify');
      expect(notify).toBeDefined();
      expect(notify).toMatchObject({
        type: 'notify',
        chatId,
        channel: 'speakers',
        message: 'bus delayed',
      });
    } finally {
      await app.close();
    }
  });

  it('tells a snoozed caller chat it is snoozed, and still delivers', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.snooze.set(chatId, Date.now() + 3_600_000);
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/notify',
        headers: AUTH,
        payload: { message: 'log in', priority: 'normal', callerChatId: chatId },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, snoozed: true });
      expect(upstream.some((e) => e.type === 'notify' && e.chatId === chatId)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('an urgent notify reports into a snoozed chat and keeps the snooze', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.snooze.set(chatId, Date.now() + 3_600_000);
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/notify',
        headers: AUTH,
        payload: { message: 'disk full', priority: 'urgent', callerChatId: chatId },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, snoozed: true });
      expect(daemon.chatState.get(chatId)?.snoozedUntil).not.toBeNull();
      expect(daemon.chatState.get(chatId)?.declaredStatus).toMatchObject({
        kind: 'report',
        text: 'disk full',
      });
      expect(daemon.stateEvent.build(chatId)?.snoozeShown).toBe(true);
      expect(upstream.some((e) => e.type === 'notify' && e.chatId === chatId)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('returns 404 for unknown caller', async () => {
    const { daemon, jobs } = setup();
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/notify',
        headers: AUTH,
        payload: { channel: 'push', message: 'x', callerChatId: 'nope' },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  // spec/09 § `### push` — deepLink is carried through the UDS body onto the
  // emitted wire event so the server can act on it and the chat transcript
  // can render the same link (03-wire-protocol.md's `notify` event shape).
  it('passes deepLink through onto the emitted notify wire event', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/notify',
        headers: AUTH,
        payload: {
          channel: 'push',
          message: 'Route ready',
          deepLink: 'citymapper://directions?startcoord=51.4,-2.6&endcoord=51.45,-2.58',
          callerChatId: chatId,
        },
      });
      expect(res.statusCode).toBe(200);
      const notify = upstream.find((e) => e.type === 'notify');
      expect(notify).toMatchObject({
        type: 'notify',
        chatId,
        channel: 'push',
        message: 'Route ready',
        deepLink: 'citymapper://directions?startcoord=51.4,-2.6&endcoord=51.45,-2.58',
      });
    } finally {
      await app.close();
    }
  });

  it('omits deepLink from the emitted wire event when not given', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/notify',
        headers: AUTH,
        payload: { channel: 'push', message: 'x', callerChatId: chatId },
      });
      expect(res.statusCode).toBe(200);
      const notify = upstream.find((e) => e.type === 'notify') as Record<string, unknown>;
      expect('deepLink' in notify).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe('UDS /internal/call', () => {
  it('emits a patch.call wire event for the caller chat by default', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/call',
        headers: AUTH,
        payload: { callerChatId: chatId, message: 'urgent' },
      });
      expect(res.statusCode).toBe(200);
      const call = upstream.find((e) => e.type === 'patch.call');
      expect(call).toMatchObject({ type: 'patch.call', chatId, message: 'urgent' });
    } finally {
      await app.close();
    }
  });

  it('uses the explicit chatId when provided', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const callerId = await daemon.spawner.spawn({ folder });
    const targetId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/call',
        headers: AUTH,
        payload: { callerChatId: callerId, chatId: targetId },
      });
      expect(res.statusCode).toBe(200);
      const call = upstream.find((e) => e.type === 'patch.call');
      expect(call).toMatchObject({ type: 'patch.call', chatId: targetId });
    } finally {
      await app.close();
    }
  });
  it('with Agents can call you off, rings nothing, speaks nothing, and tells the agent why', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const spoken: string[] = [];
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
        interruptOpenCall: (text) => {
          spoken.push(text);
          return true;
        },
        agentsCanCall: () => false,
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/call',
        headers: AUTH,
        payload: { callerChatId: chatId, message: 'need a decision' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { ok: boolean; rang: boolean; message: string };
      expect(body.rang).toBe(false);
      expect(body.message).toMatch(/turned off agent calls/);
      expect(upstream.some((e) => e.type === 'patch.call')).toBe(false);
      expect(spoken).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('with Agents can call you on, rings as before', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        emitWire: (e) => upstream.push(e),
        agentsCanCall: () => true,
      }),
    );
    try {
      await app.inject({
        method: 'POST',
        url: '/internal/call',
        headers: AUTH,
        payload: { callerChatId: chatId, message: 'need a decision' },
      });
      expect(upstream.some((e) => e.type === 'patch.call')).toBe(true);
    } finally {
      await app.close();
    }
  });
});
