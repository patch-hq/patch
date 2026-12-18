// The policy of src/notifications/call-orchestrator.ts: whether a patch_call
// rings, is spoken, or is not placed, and what is pushed. The ringing call
// itself is the host's record (host/test/calls).

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { NotificationRouter } from '../src/notifications/router.js';
import { CallOrchestrator } from '../src/notifications/call-orchestrator.js';
import { generateUserKeypair } from '@patch/auth';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const silent = pino({ level: 'silent' });
const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(9));

interface FakeWsHub {
  sendToKind: (kind: string, ev: WireEvent) => number;
  sendToKinds: (kinds: ReadonlySet<string>, ev: WireEvent) => number;
  sendToSurface: (id: string, ev: WireEvent) => boolean;
  sendToAll: (ev: WireEvent) => number;
  ringCall: (ev: WireEvent) => boolean;
  rung: WireEvent[];
  delivered: { event: WireEvent; surfaceId?: string }[];
}

function makeFakeWsHub(): FakeWsHub {
  const delivered: FakeWsHub['delivered'] = [];
  const rung: WireEvent[] = [];
  return {
    delivered,
    rung,
    ringCall: (ev) => (rung.push(ev), true),
    sendToKind: (_kind, ev) => {
      delivered.push({ event: ev });
      return 1;
    },
    sendToKinds: (_kinds, ev) => {
      delivered.push({ event: ev });
      return 1;
    },
    sendToSurface: (id, ev) => {
      delivered.push({ event: ev, surfaceId: id });
      return true;
    },
    sendToAll: (ev) => {
      delivered.push({ event: ev });
      return 1;
    },
  };
}

/** The orchestrator's three ports, backed by one fake: a chat on `host-1`, whose link records what it is sent. */
function wired(hub: FakeWsHub) {
  return {
    connections: hub,
    hostLink: { sendTo: (_hostId: string, _from: string, ev: WireEvent) => hub.ringCall(ev) },
    chats: { open: async () => ({ hostId: 'host-1' }) as never },
  };
}

function makeRouter(dir: string): NotificationRouter {
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: ACCOUNT });
  const presence = new PresenceTracker();
  return new NotificationRouter({
    logger: silent,
    registry,
    presence,
    connections: makeFakeWsHub() as never,
    dataDir: dir,
  });
}

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'patch-call-orch-'));
}

describe('CallOrchestrator — fanout failure catches', () => {
  const place = async (route: (event: { channel: string }) => Promise<void>): Promise<string> => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const router = makeRouter(dir);
    vi.spyOn(router, 'route').mockImplementation(route as never);
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      idGenerator: () => 'call-fail',
    });
    return orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'hi' });
  };

  it('does not throw when the desktop notify rejects', async () => {
    await expect(
      place(async (e) => {
        if (e.channel === 'desktop') throw new Error('desktop unreachable');
      }),
    ).resolves.toBe('call-fail');
  });

  it('does not throw when the push notify rejects', async () => {
    await expect(
      place(async (e) => {
        if (e.channel === 'push') throw new Error('no push backend configured');
      }),
    ).resolves.toBe('call-fail');
  });

  it('still resolves when the chat host cannot be reached', async () => {
    const wsHub = { ...makeFakeWsHub(), ringCall: () => false };
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router: makeRouter(tmpDir()),
    });
    await expect(orch.startCall({ type: 'patch.call', chatId: 'c1' })).resolves.toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});

describe('CallOrchestrator.missed — a call that rang unanswered', () => {
  const record = (message?: string) =>
    ({
      callId: 'call-1',
      kind: 'agent',
      chatId: 'c1',
      state: 'ended',
      endReason: 'unanswered',
      ...(message !== undefined ? { message } : {}),
      surfaceId: null,
      surfaceKind: null,
      sessionId: null,
      startedAt: 1,
      rev: 2,
    }) as const;

  it('pushes what the agent said, or that a call was missed', async () => {
    const router = makeRouter(tmpDir());
    const routeSpy = vi.spyOn(router, 'route').mockResolvedValue();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(makeFakeWsHub()),
      router,
    });
    await orch.missed(record('pick up'));
    await orch.missed(record());
    expect(routeSpy.mock.calls.map(([e]) => (e as { message: string }).message)).toEqual([
      'pick up',
      'Missed call from Patch',
    ]);
  });

  it('posts the missed-call push silently, for the calling chat', async () => {
    const router = makeRouter(tmpDir());
    const routeSpy = vi.spyOn(router, 'route').mockResolvedValue();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(makeFakeWsHub()),
      router,
    });
    await orch.missed(record('pick up'));
    expect(routeSpy.mock.calls[0]?.[0]).toMatchObject({
      channel: 'push',
      chatId: 'c1',
      priority: 'silent',
    });
  });

  it('does not throw when the push rejects', async () => {
    const router = makeRouter(tmpDir());
    vi.spyOn(router, 'route').mockRejectedValue(new Error('no push backend configured'));
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(makeFakeWsHub()),
      router,
    });
    await expect(orch.missed(record())).resolves.toBeUndefined();
  });
});

describe('CallOrchestrator — not placed', () => {
  const quiet = async (deps: Partial<ConstructorParameters<typeof CallOrchestrator>[0]>) => {
    const wsHub = makeFakeWsHub();
    const router = makeRouter(tmpDir());
    const routeSpy = vi.spyOn(router, 'route');
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      ...deps,
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'hi' });
    return { wsHub, routeSpy };
  };

  it('a snoozed chat neither rings nor notifies', async () => {
    const { wsHub, routeSpy } = await quiet({ isChatSnoozed: async () => true });
    expect(wsHub.rung).toEqual([]);
    expect(routeSpy).not.toHaveBeenCalled();
  });

  it('with agent calls off nothing rings, whatever the host believes', async () => {
    const { wsHub, routeSpy } = await quiet({
      agentCalls: () => ({ canCall: false, autoAnswer: false }),
    });
    expect(wsHub.rung).toEqual([]);
    expect(routeSpy).not.toHaveBeenCalled();
  });
});

describe('CallOrchestrator — ringing', () => {
  it('asks the chat host to ring, and pushes and notifies the desktop with the call id', async () => {
    const wsHub = makeFakeWsHub();
    const router = makeRouter(tmpDir());
    const routeSpy = vi.spyOn(router, 'route').mockResolvedValue();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      idGenerator: () => 'call-ring',
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'picking up?' });
    expect(wsHub.rung).toEqual([
      { type: 'chat.call_request', callId: 'call-ring', chatId: 'c1', message: 'picking up?' },
    ]);
    expect(routeSpy.mock.calls.map(([e]) => [e.channel, e.callId])).toEqual([
      ['desktop', 'call-ring'],
      ['push', 'call-ring'],
    ]);
  });

  it('the push names the calling chat, so a phone can ring with no app running', async () => {
    const router = makeRouter(tmpDir());
    const routeSpy = vi.spyOn(router, 'route').mockResolvedValue();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(makeFakeWsHub()),
      chats: { open: async () => ({ hostId: 'host-1', name: 'Build watcher' }) as never },
      router,
      idGenerator: () => 'call-ring',
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'done' });
    const push = routeSpy.mock.calls.map(([e]) => e).find((e) => e.channel === 'push');
    expect(push).toMatchObject({ callerName: 'Build watcher' });
  });

  it('answered automatically, it rings with the flag, and only the push goes out', async () => {
    const wsHub = makeFakeWsHub();
    const router = makeRouter(tmpDir());
    const routeSpy = vi.spyOn(router, 'route').mockResolvedValue();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      idGenerator: () => 'call-auto-answer',
      agentCalls: () => ({ canCall: true, autoAnswer: true }),
      userAtComputer: () => false,
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'hi' });
    expect(wsHub.rung[0]).toMatchObject({ autoAnswer: true });
    expect(routeSpy.mock.calls.map(([e]) => [e.channel, e.autoAnswer])).toEqual([['push', true]]);
  });

  it('at a computer, auto-answer rings as usual', async () => {
    const wsHub = makeFakeWsHub();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router: makeRouter(tmpDir()),
      agentCalls: () => ({ canCall: true, autoAnswer: true }),
      userAtComputer: () => true,
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1' });
    expect(wsHub.rung[0]).not.toHaveProperty('autoAnswer');
  });
});

describe('CallOrchestrator — reach (spec/09 § Reaching the user)', () => {
  it('under auto-notify a call is spoken aloud, never rung', async () => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const router = makeRouter(dir);
    const routeSpy = vi.spyOn(router, 'route');
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      idGenerator: () => 'call-auto',
      reach: () => 'auto-notify',
      speakTarget: () => ({ surfaceId: 's-desk', surfaceKind: 'desktop', evidence: 'test' }),
    });
    await orch.startCall({
      type: 'patch.call',
      chatId: 'c1',
      message: 'the bus chat is blocked on a permission',
    });
    // One frame out, and it is the spoken one — no ring, and no push/desktop
    // fanout, because nobody is being asked to accept anything.
    expect(wsHub.delivered.map((d) => d.event.type)).toEqual(['chat.speak']);
    expect(wsHub.delivered[0]!.surfaceId).toBe('s-desk');
    expect(wsHub.delivered[0]!.event).toMatchObject({
      chatId: 'c1',
      message: 'the bus chat is blocked on a permission',
    });
    expect(routeSpy).not.toHaveBeenCalled();
  });

  it('under auto-notify with no surface to speak on, it sends a notification and speaks nowhere', async () => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const router = makeRouter(dir);
    const routeSpy = vi.spyOn(router, 'route').mockResolvedValue();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      idGenerator: () => 'call-nobody',
      reach: () => 'auto-notify',
      speakTarget: () => null,
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'blocked' });
    expect(wsHub.delivered).toEqual([]);
    expect(routeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'c1', channel: 'push', message: 'blocked' }),
    );
  });

  it('under notify it rings, which is the default when no reach is wired', async () => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router: makeRouter(dir),
      idGenerator: () => 'call-ring',
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1', message: 'picking up?' });
    expect(wsHub.rung.map((e) => e.type)).toEqual(['chat.call_request']);
    expect(wsHub.delivered.map((d) => d.event.type)).not.toContain('chat.speak');
  });

  it('speak-only (the feed) is spoken under auto-notify', async () => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router: makeRouter(dir),
      idGenerator: () => 'call-feed-auto',
      reach: () => 'auto-notify',
      speakTarget: () => ({ surfaceId: 's-desk', surfaceKind: 'desktop', evidence: 'test' }),
    });
    await orch.startCall({
      type: 'patch.call',
      chatId: 'c1',
      message: 'Forage finished.',
      speakOnly: true,
    });
    expect(wsHub.delivered.map((d) => d.event.type)).toEqual(['chat.speak']);
  });

  it('speak-only (the feed) never rings under notify — nothing goes out at all', async () => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const router = makeRouter(dir);
    const routeSpy = vi.spyOn(router, 'route');
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router,
      idGenerator: () => 'call-feed-notify',
      reach: () => 'notify',
    });
    await orch.startCall({
      type: 'patch.call',
      chatId: 'c1',
      message: 'Forage finished.',
      speakOnly: true,
    });
    expect(wsHub.delivered).toEqual([]);
    expect(wsHub.rung).toEqual([]);
    expect(routeSpy).not.toHaveBeenCalled();
  });

  it('a call with no message still rings under auto-notify — there is nothing to speak', async () => {
    const dir = tmpDir();
    const wsHub = makeFakeWsHub();
    const orch = new CallOrchestrator({
      logger: silent,
      ...wired(wsHub),
      router: makeRouter(dir),
      idGenerator: () => 'call-bare',
      reach: () => 'auto-notify',
    });
    await orch.startCall({ type: 'patch.call', chatId: 'c1' });
    expect(wsHub.rung.map((e) => e.type)).toEqual(['chat.call_request']);
  });
});
