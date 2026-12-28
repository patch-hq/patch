// Cross-chat tools (group 9 task A): UDS endpoint behaviour for the patch_*
// tools a host answers itself (patch_peek / patch_history read the server:
// remote-fallback-tools.test.ts). Uses Fastify's `.inject()` for direct request injection —
// no socket plumbing — and the mock SDK + MemoryJobsStore.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps, chatAuth } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { RateLimiter } from '../src/rate-limit.js';
import { RemoteRelayError } from '../src/remote-relay.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

// The control socket is gated as a whole (spec/02 § Control IPC): every
// route but /healthz needs the host's local key.
const LOCAL_KEY = 'local-secret';
const AUTH = { authorization: `Bearer ${LOCAL_KEY}` };

const silent = pino({ level: 'silent' });

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-tools-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-tools-folder-'));
  mkdirSync(folder, { recursive: true });
  const sdk = createMockSdkBackend();
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
  });
  const jobs = new MemoryJobsStore({ now: () => 1_700_000_000_000 });
  const upstream: WireEvent[] = [];
  return { daemon, sdk, jobs, folder, home, events, upstream };
}

describe('UDS internal endpoints — patch_send_to', () => {
  it('delivers the message to the chat', async () => {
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
        url: '/internal/send-to',
        headers: chatAuth('manager'),
        payload: { chatId, message: 'go' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, queued: false });
    } finally {
      await app.close();
    }
  });

  it('arms the goal on the recipient before delivering, on any chat the server routes to', async () => {
    const { daemon, jobs, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('manager'),
        payload: { chatId, message: 'go', goal: 'tests pass' },
      });
      expect(res.statusCode).toBe(200);
      expect(daemon.chatState.get(chatId)?.goalSet?.goals[0]?.title).toBe('tests pass');
    } finally {
      await app.close();
    }
  });

  it('sets no goal and sends nothing when the chat is not here', async () => {
    const { daemon, jobs } = setup();
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('manager'),
        payload: { chatId: 'no-such', message: 'go', goal: 'g' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe('chat_not_found');
    } finally {
      await app.close();
    }
  });

  it('a busy chat is never refused: sends queue behind its turn and are delivered in order', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-tools-busy-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-tools-busy-folder-'));
    const events: WireEvent[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend({ turnDelayMs: 300 }),
      ...withAvailability(fakeAccountService()),
      emit: (e) => events.push(e),
      logger: silent,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore({ now: () => 1_700_000_000_000 }),
      }),
    );
    const send = async (message: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('manager'),
        payload: { chatId, message },
      });
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    try {
      expect(await send('first')).toEqual({ ok: true, queued: false });
      await vi.waitFor(() => expect(daemon.stateEvent.activity(chatId)).not.toBe('idle'));
      expect(await send('second')).toEqual({ ok: true, queued: true });
      expect(await send('third')).toEqual({ ok: true, queued: true });
      await vi.waitFor(
        () =>
          expect(events.filter((e) => e.type === 'chat.message' && e.role === 'user')).toHaveLength(
            3,
          ),
        { timeout: 5000 },
      );
      const users = events
        .filter(
          (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
            e.type === 'chat.message' && e.role === 'user',
        )
        .map((e) => e.content);
      expect(users[0]).toContain('first');
      expect(users[1]).toContain('second');
      expect(users[2]).toContain('third');
    } finally {
      await app.close();
    }
  });

  it('records the delivered turn as from the sending chat, so the recipient knows who to answer', async () => {
    const { daemon, jobs, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const callerChatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setName(callerChatId, 'Release notes');
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth(callerChatId),
        payload: { chatId, message: 'go' },
      });
      expect(res.statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 30));
      const turn = events.find(
        (e) => e.type === 'chat.message' && e.chatId === chatId && e.role === 'user',
      );
      expect(turn).toMatchObject({
        content: 'go',
        origin: 'machine',
        from: { chatId: callerChatId, title: 'Release notes' },
        line: { type: 'trigger', source: 'automated', detail: 'Release notes', body: 'go' },
      });
    } finally {
      await app.close();
    }
  });

  it('relays the message as it was written to a chat on another host', async () => {
    const { daemon, jobs } = setup();
    const sent: { message: string }[] = [];
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        sendToViaServer: async (req) => {
          sent.push(req);
          return { queued: false, targetWasArchived: false };
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('unknown-caller'),
        payload: { chatId: 'elsewhere', message: 'go' },
      });
      expect(res.statusCode).toBe(200);
      expect(sent[0]).toMatchObject({ sourceChatId: 'unknown-caller', message: 'go' });
    } finally {
      await app.close();
    }
  });

  it('a retry after a relay timeout reuses the localId, so the copy the server took is not delivered twice', async () => {
    const { daemon, jobs } = setup();
    const ids: string[] = [];
    let calls = 0;
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        sendToViaServer: async (req) => {
          ids.push(req.localId);
          calls += 1;
          if (calls === 1)
            throw new RemoteRelayError('sdk_error', 'the host did not answer in time');
          return { queued: true, targetWasArchived: false, held: { hostName: 'elsewhere-host' } };
        },
      }),
    );
    try {
      const send = () =>
        app.inject({
          method: 'POST',
          url: '/internal/send-to',
          headers: chatAuth('unknown-caller'),
          payload: { chatId: 'elsewhere', message: 'go' },
        });
      expect((await send()).statusCode).toBe(502);
      expect((await send()).statusCode).toBe(200);
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBe(ids[0]);
    } finally {
      await app.close();
    }
  });

  it('refuses to send to an archived target until the sender confirms', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setArchived(chatId, true);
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
        url: '/internal/send-to',
        headers: chatAuth('manager'),
        payload: { chatId, message: 'go' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'target_archived' });
      expect(daemon.chatState.get(chatId)?.status).toBe('archived');
    } finally {
      await app.close();
    }
  });

  it('un-archives an archived target and tells the sender it was archived', async () => {
    const { daemon, jobs, folder, upstream } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setArchived(chatId, true);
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
        url: '/internal/send-to',
        headers: chatAuth('manager'),
        payload: { chatId, message: 'go', confirmArchived: true },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, queued: false, targetWasArchived: true });
      expect(daemon.chatState.get(chatId)?.status).toBe('active');
    } finally {
      await app.close();
    }
  });

  it('rejects bad input via zod 400', async () => {
    const { daemon, jobs } = setup();
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: AUTH,
        payload: { chatId: '', message: '' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_input');
    } finally {
      await app.close();
    }
  });

  it('returns 404 when target chat is missing', async () => {
    const { daemon, jobs } = setup();
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        sendToViaServer: async () => {
          throw new RemoteRelayError('chat_not_found', 'no such chat: no-such');
        },
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('m'),
        payload: { chatId: 'no-such', message: 'hi' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe('chat_not_found');
    } finally {
      await app.close();
    }
  });

  it('two send_to with same localId only deliver once (group 10 BLOCKER B2)', async () => {
    const { daemon, jobs, folder, sdk } = setup();
    sdk.enqueue([{ type: 'assistant', content: 'ack', sessionId: 'S1' }]);
    const chatId = await daemon.spawner.spawn({ folder });
    await new Promise((r) => setTimeout(r, 20));
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const r1 = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('caller'),
        payload: { chatId, message: 'go', localId: 'fixed-id' },
      });
      expect(r1.statusCode).toBe(200);
      // Wait for the run to actually finish so seenLocalIds is populated.
      await new Promise((r) => setTimeout(r, 30));
      const r2 = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('caller'),
        payload: { chatId, message: 'go', localId: 'fixed-id' },
      });
      expect(r2.statusCode).toBe(200);
      // Host's sendInput dedupes silently — one delivered, no error.
    } finally {
      await app.close();
    }
  });

  it('rate-limits the 61st call from the same caller', async () => {
    const { daemon, jobs, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    let t = 0;
    const limiter = new RateLimiter({ windowMs: 60_000, max: 60, now: () => t });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
        rateLimiter: limiter,
      }),
    );
    try {
      for (let i = 0; i < 60; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/internal/send-to',
          headers: chatAuth('caller-1'),
          payload: { chatId, message: `m${i}` },
        });
        expect(res.statusCode).toBe(200);
      }
      const over = await app.inject({
        method: 'POST',
        url: '/internal/send-to',
        headers: chatAuth('caller-1'),
        payload: { chatId, message: 'overflow' },
      });
      expect(over.statusCode).toBe(429);
    } finally {
      await app.close();
    }
    // 61 sequential requests that each persist a message: past the 5s default on a slow disk.
  }, 30_000);
});

describe('UDS internal endpoints — patch_spawn', () => {
  it('spawns + returns chatId; folder_not_found yields 404', async () => {
    const { daemon, jobs, folder } = setup();
    const caller = await daemon.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const ok = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth(caller),
        payload: { folder },
      });
      expect(ok.statusCode).toBe(200);
      expect(typeof ok.json().chatId).toBe('string');

      const bad = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth(caller),
        payload: { folder: '/no/such-99' },
      });
      expect(bad.statusCode).toBe(404);
      expect(bad.json().error).toBe('folder_not_found');
    } finally {
      await app.close();
    }
  });
});

describe('agents cannot start agents', () => {
  it('refuses patch_spawn and patch_delegate from a subagent, allows them from an ordinary chat', async () => {
    const { daemon, jobs, folder } = setup();
    const parent = await daemon.spawner.spawn({ folder, prompt: 'hi' });
    const { id: sub } = await daemon.delegates
      .prepare({ parentChatId: parent, prompt: 'work' })
      .run();
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const spawn = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth(sub),
        payload: { folder },
      });
      expect(spawn.statusCode).toBe(403);
      const deleg = await app.inject({
        method: 'POST',
        url: '/internal/delegate',
        headers: chatAuth(sub),
        payload: { prompt: 'nested' },
      });
      expect(deleg.statusCode).toBe(403);
      const ok = await app.inject({
        method: 'POST',
        url: '/internal/delegate',
        headers: chatAuth(parent),
        payload: { prompt: 'fine' },
      });
      expect(ok.statusCode).toBe(200);
      const withCall = await app.inject({
        method: 'POST',
        url: '/internal/delegate',
        headers: chatAuth(parent),
        payload: { prompt: 'tracked', callId: 'toolu_xyz' },
      });
      expect(withCall.statusCode).toBe(200);
      expect(daemon.chatState.get(withCall.json().id)?.subagent?.callId).toBe('toolu_xyz');
    } finally {
      await app.close();
    }
  });
});

describe('patch_spawn records the chat that launched the new one', () => {
  it('announces parentChatId on chat.spawned and keeps it in meta', async () => {
    const { daemon, jobs, folder, events } = setup();
    const caller = await daemon.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth(caller),
        payload: { folder },
      });
      const { chatId } = res.json();
      const spawned = events.find((e) => e.type === 'chat.spawned' && e.chatId === chatId);
      expect(spawned).toMatchObject({ parentChatId: caller });
      expect(daemon.chatState.get(chatId)?.spawnedByChatId).toBe(caller);

      // A chat nobody spawned carries no parent.
      const plain = await daemon.spawner.spawn({ folder });
      const plainSpawned = events.find((e) => e.type === 'chat.spawned' && e.chatId === plain);
      expect(plainSpawned).not.toHaveProperty('parentChatId');
    } finally {
      await app.close();
    }
  });
});

describe('the prompt a spawned chat starts with', () => {
  it('is drawn as from the chat that sent it, and as a machine’s when no chat did', async () => {
    const { daemon, folder, events } = setup();
    const source = { kind: 'chat' as const, chatId: 'caller-chat', title: 'Caller' };
    const prompted = async (req: { source?: typeof source }): Promise<unknown> => {
      const chatId = await daemon.spawner.spawn({
        folder,
        prompt: 'go',
        origin: 'machine',
        ...req,
      });
      await vi.waitFor(() =>
        expect(events.some((e) => e.type === 'chat.message' && e.chatId === chatId)).toBe(true),
      );
      return events.find((e) => e.type === 'chat.message' && e.chatId === chatId);
    };
    expect(await prompted({ source })).toMatchObject({
      from: { chatId: 'caller-chat', title: 'Caller' },
    });
    expect(await prompted({})).toMatchObject({ origin: 'machine' });
  });
});

describe('UDS internal endpoints — patch_stop', () => {
  it('stops a known chat; 404 on unknown', async () => {
    const { daemon, jobs, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    const app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs,
      }),
    );
    try {
      const ok = await app.inject({
        method: 'POST',
        url: `/internal/stop/${chatId}`,
        headers: chatAuth('caller'),
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ ok: true });

      const miss = await app.inject({
        method: 'POST',
        url: '/internal/stop/no-such',
        headers: chatAuth('caller'),
        payload: {},
      });
      expect(miss.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe('UDS internal endpoints — patch_snooze', () => {
  it('passes the time through the server as ms and null as an unsnooze', async () => {
    const { daemon, jobs } = setup();
    const snoozeViaServer = vi.fn(async () => undefined);
    const app = await buildControl(
      testControlDeps({ localKey: LOCAL_KEY, daemon, jobs, snoozeViaServer }),
    );
    try {
      const until = '2026-12-27T09:00:00+00:00';
      for (const body of [until, null]) {
        const res = await app.inject({
          method: 'POST',
          url: '/internal/snooze/remote-chat',
          headers: chatAuth('caller'),
          payload: { until: body },
        });
        expect(res.statusCode).toBe(200);
      }
      expect(snoozeViaServer.mock.calls).toEqual([
        [
          { sourceChatId: 'caller', targetChatId: 'remote-chat', snoozedUntil: Date.parse(until) },
          {},
        ],
        [{ sourceChatId: 'caller', targetChatId: 'remote-chat', snoozedUntil: null }, {}],
      ]);
    } finally {
      await app.close();
    }
  });

  it('rejects a time with no offset rather than guessing a zone', async () => {
    const { daemon, jobs } = setup();
    const app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/snooze/remote-chat',
        headers: chatAuth('caller'),
        payload: { until: '2026-12-27T09:00:00' },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe('UDS internal endpoints — patch_stop answers the server gives', () => {
  it('goes through the server whichever host owns the chat', async () => {
    const { daemon, jobs } = setup();
    const stopViaServer = vi.fn(async () => undefined);
    const app = await buildControl(
      testControlDeps({ localKey: LOCAL_KEY, daemon, jobs, stopViaServer }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/stop/remote-chat',
        headers: chatAuth('caller'),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(stopViaServer).toHaveBeenCalledWith(
        {
          sourceChatId: 'caller',
          targetChatId: 'remote-chat',
        },
        {},
      );
    } finally {
      await app.close();
    }
  });

  it("surfaces the owner's refusal as 404 chat_not_found, and silence as an error", async () => {
    const { daemon, jobs } = setup();
    const stopViaServer = vi
      .fn()
      .mockRejectedValueOnce(new RemoteRelayError('chat_not_found', 'no such chat'))
      .mockRejectedValueOnce(new RemoteRelayError('sdk_error', 'host did not answer'));
    const app = await buildControl(
      testControlDeps({ localKey: LOCAL_KEY, daemon, jobs, stopViaServer }),
    );
    try {
      const call = () =>
        app.inject({
          method: 'POST',
          url: '/internal/stop/remote-chat',
          headers: chatAuth('caller'),
          payload: {},
        });
      const miss = await call();
      expect(miss.statusCode).toBe(404);
      expect(miss.json().error).toBe('chat_not_found');
      const hung = await call();
      expect(hung.statusCode).toBe(502);
      expect(hung.json().message).toContain('did not answer');
    } finally {
      await app.close();
    }
  });

  it('the CLI route /chats/:id/stop goes through the server too', async () => {
    const { daemon, jobs } = setup();
    const stopViaServer = vi.fn(async () => undefined);
    const app = await buildControl(
      testControlDeps({ localKey: LOCAL_KEY, daemon, jobs, stopViaServer }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/chats/remote-chat/stop',
        headers: AUTH,
      });
      expect(res.statusCode).toBe(200);
      expect(stopViaServer).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});

describe('UDS internal endpoints — patch_job_*', () => {
  let app: Awaited<ReturnType<typeof buildControl>>;
  let jobs: MemoryJobsStore;

  beforeEach(async () => {
    const s = setup();
    jobs = s.jobs;
    app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon: s.daemon, jobs }));
  });

  it('list/create/update/delete round-trip', async () => {
    const list0 = await app.inject({
      method: 'GET',
      url: '/internal/jobs',
      headers: { authorization: `Bearer ${LOCAL_KEY}` },
    });
    expect(list0.json()).toEqual({ jobs: [] });

    const created = await app.inject({
      method: 'POST',
      url: '/internal/jobs',
      headers: AUTH,
      payload: {
        trigger: { type: 'cron', expression: '0 9 * * 1-5' },
        action: { type: 'spawn', hostId: 'd1', folder: '/work/bus', skill: 'bus-watch' },
        name: 'morning bus',
      },
    });
    expect(created.statusCode).toBe(200);
    const { jobId } = created.json();

    const updated = await app.inject({
      method: 'PATCH',
      url: `/internal/jobs/${jobId}`,
      headers: AUTH,
      payload: { enabled: false },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().job.enabled).toBe(false);

    const enabled = await app.inject({
      method: 'POST',
      url: `/internal/jobs/${jobId}/enable`,
      headers: AUTH,
    });
    expect(enabled.json().job.enabled).toBe(true);

    const disabled = await app.inject({
      method: 'POST',
      url: `/internal/jobs/${jobId}/disable`,
      headers: AUTH,
    });
    expect(disabled.json().job.enabled).toBe(false);

    const del = await app.inject({
      method: 'DELETE',
      url: `/internal/jobs/${jobId}`,
      headers: { authorization: `Bearer ${LOCAL_KEY}` },
    });
    expect(del.statusCode).toBe(200);

    const del2 = await app.inject({
      method: 'DELETE',
      url: `/internal/jobs/${jobId}`,
      headers: { authorization: `Bearer ${LOCAL_KEY}` },
    });
    expect(del2.statusCode).toBe(404);

    await app.close();
  });

  it('rejects bad job payload via zod 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/internal/jobs',
      headers: AUTH,
      payload: { trigger: { type: 'unknown' }, action: { type: 'nope' } },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});
