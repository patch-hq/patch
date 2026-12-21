// The server-run message queue (spec/04 § Message queueing): messages that
// arrive behind a running turn wait on the server, which decides when each one
// reaches the agent.

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { HELD_INPUT_MAX_AGE_MS, type ChatInputEvent, type WireEvent } from '@patch/wire';
import type { ChatState } from '../src/chat-state.js';
import { markAway, stateRig } from './helpers/chat-state-rig.js';
import { observe } from './helpers/observe.js';
import { ServerQueue, type ServerQueueDeps } from '../src/server-queue.js';
import { QueueTracker } from '../src/queue-tracker.js';
import { createHostFacts, hostSnapshot } from './support/turn-facts.js';

const logger = pino({ level: 'silent' });

const input = (localId: string, over: Partial<ChatInputEvent> = {}): ChatInputEvent =>
  ({
    type: 'chat.input',
    chatId: 'c1',
    message: `text ${localId}`,
    localId,
    ...over,
  }) as ChatInputEvent;

const spawned = (chatId = 'c1', hostId = 'd1'): WireEvent =>
  ({ type: 'chat.spawned', chatId, hostId, folder: '/w', seq: 1, ts: 0 }) as WireEvent;

const state = (activity: string, over: Record<string, unknown> = {}): WireEvent =>
  ({
    type: 'chat.state',
    chatId: 'c1',
    hostId: 'd1',
    activity,
    permissionMode: 'auto',
    folder: '/w',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    ...over,
  }) as WireEvent;

describe('ServerQueue', () => {
  let dir: string;
  let chats: ChatState;
  let injected: WireEvent[];
  let sent: Array<{ hostId: string; surfaceId: string; event: WireEvent }>;
  let held: WireEvent[];
  let online: boolean;

  const queueChats = (): ServerQueueDeps['chats'] => ({
    get: (chatId) => chats.held(chatId),
    factsOf: (chatId) => chats.factsOf(chatId),
    isHostAway: (hostId) => chats.isHostAway(hostId),
  });

  const make = (extra: Partial<ServerQueueDeps> = {}): ServerQueue => {
    const queue = new ServerQueue({
      chats: queueChats(),
      sendTo: (hostId, surfaceId, event) => {
        if (event.type === 'chat.queue_held') held.push(event);
        else sent.push({ hostId, surfaceId, event });
      },
      isOnline: () => online,
      openChats: async (ids) => {
        await Promise.all(ids.map((id) => chats.open(id)));
      },
      inject: (e) => injected.push(e),
      onOwedChange: (chatId) => void chats.recompute(chatId),
      dataDir: dir,
      logger,
      ...extra,
    });
    chats.onHostFacts((chatId, hostId) => queue.hostSnapshot(chatId, hostId));
    chats.connect({ owed: (chatId) => queue.owes(chatId) });
    return queue;
  };

  /**
   * What production does: the registry's gate applies a host frame's facts,
   * then the queue's gate sees it. A frame describing the host as running or
   * idle is sent as the facts a host reports.
   */
  let hostFacts = createHostFacts('d1');
  const hostFrame = async (queue: ServerQueue, event: WireEvent): Promise<WireEvent | null> => {
    let gated: WireEvent | null = null;
    for (const e of hostFacts(event)) {
      gated = queue.gate(chats.gate(e));
      await chats.settled();
    }
    return gated;
  };

  const goesAway = (queue: ServerQueue): WireEvent | null =>
    queue.gate({ type: 'host.offline', hostId: 'd1' } as WireEvent);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-sq-'));
    chats = (await stateRig({ logger })).state;
    hostFacts = createHostFacts('d1');
    injected = [];
    sent = [];
    held = [];
    online = true;
    await observe(chats, spawned());
  });
  afterEach(async () => {
    // A write a test did not wait for must land before the database closes.
    await chats.settled();
    rmSync(dir, { recursive: true, force: true });
  });

  const ids = (): string[] => sent.map((s) => (s.event as ChatInputEvent).localId);
  /** The host acknowledges a message: it holds it now. */
  const ack = (q: ServerQueue, localId: string): void =>
    void q.gate({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);

  test('a message for a chat with nothing running goes to the host at once, and stays in flight until acknowledged', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    expect(q.enqueue('srf-1', input('L1'))).toBe(true);
    expect(ids()).toEqual(['L1']);
    expect(injected.filter((e) => e.type === 'chat.queued')).toEqual([]);
    // In flight: the chat reads running from the queue's own fact, with no idle gap.
    expect(q.owes('c1')).toBe(true);
    await chats.settled();
    expect(chats.held('c1')?.chatStatus?.state).toBe('running');
    ack(q, 'L1');
    expect(q.owes('c1')).toBe(false);
  });

  describe('a host that takes messages straight into its running agent', () => {
    test('is handed a message at once while a turn runs and another is in flight', async () => {
      const q = make({ takesStraightIn: () => true });
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2'));
      expect(ids()).toEqual(['L1', 'L2']);
      expect(injected.filter((e) => e.type === 'chat.queued')).toEqual([]);
    });

    test('still holds a message while the host is away, and hands all of them on its return', async () => {
      const q = make({ takesStraightIn: () => true });
      online = false;
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2'));
      expect(ids()).toEqual([]);
      online = true;
      await hostFrame(q, state('running'));
      q.hostFactsChanged('c1', 'd1');
      expect(ids()).toEqual(['L1', 'L2']);
    });

    test('is not handed a message while it is short of memory', async () => {
      const q = make({ takesStraightIn: () => true, hostCritical: () => true });
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      expect(ids()).toEqual([]);
    });

    test('passes a cancel of a message it holds on to the host, tagged with the surface that asked', async () => {
      const q = make({ takesStraightIn: () => true });
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      ack(q, 'L1');
      expect(q.unqueue('c1', 'L1')).toBe(false);
      expect(
        q.passToHost({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' }, 'srf-2'),
      ).toBe(true);
      expect(sent.at(-1)).toMatchObject({
        hostId: 'd1',
        event: { type: 'chat.unqueue_request', localId: 'L1', forSurfaceId: 'srf-2' },
      });
    });
  });

  test('a host that does not take messages straight in keeps its queue, and a control is not passed on', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    expect(ids()).toEqual([]);
    expect(
      q.passToHost({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' }, 'srf-1'),
    ).toBe(false);
  });

  test('a message sent right behind one in flight waits for it, and for the turn it starts', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L2'));
    expect(ids()).toEqual(['L1']);
    expect(injected.filter((e) => e.type === 'chat.queued')).toHaveLength(1);
    // The host takes L1 and starts its turn; the facts say running before the ack.
    await hostFrame(q, state('running'));
    ack(q, 'L1');
    expect(ids()).toEqual(['L1']);
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1', 'L2']);
  });

  test('holds a message that arrives behind a running turn, and acknowledges it', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    expect(q.enqueue('srf-1', input('L1'))).toBe(true);
    expect(sent).toEqual([]);
    expect(injected).toEqual([
      { type: 'chat.input_ack', chatId: 'c1', localId: 'L1', forSurfaceId: 'srf-1' },
      {
        type: 'chat.queued',
        chatId: 'c1',
        localId: 'L1',
        message: 'text L1',
        queueSeq: 1,
        delivery: { when: 'tool', since: expect.any(Number) },
      },
    ]);
  });

  describe('telling the host what the queue holds (chat.queue_held)', () => {
    const frames = (): unknown[] => held.map((e) => (e as { chats: unknown }).chats);

    test('says held when a message waits, and not held when it has gone, once each', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2'));
      expect(frames()).toEqual([[{ chatId: 'c1', held: true }]]);
      await hostFrame(q, state('idle', { status: 'archived' }));
      expect(frames()).toEqual([[{ chatId: 'c1', held: true }], [{ chatId: 'c1', held: false }]]);
    });

    test('drops what it holds for a chat when asked, telling surfaces and the host', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2'));
      injected.length = 0;
      q.clear('c1');
      expect(injected.map((e) => [e.type, (e as { localId: string }).localId])).toEqual([
        ['chat.dequeued', 'L1'],
        ['chat.dequeued', 'L2'],
      ]);
      expect(q.owes('c1')).toBe(false);
      expect(frames().at(-1)).toEqual([{ chatId: 'c1', held: false }]);
    });

    test('keeps what it holds when the host reports an archive the person has since undone', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      chats.connect({ unapplied: () => new Set(['status'] as const) });
      await hostFrame(q, state('running', { status: 'archived' }));
      expect(q.owes('c1')).toBe(true);
    });

    test('answers every message the host sent back, even when it changes nothing', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      held.length = 0;
      await hostFrame(q, {
        type: 'host.queue_input',
        hostId: 'd1',
        event: input('L1'),
      } as WireEvent);
      expect(frames()).toEqual([[{ chatId: 'c1', held: true }]]);
    });

    test('tells a host that attaches every chat of its own the queue holds, as a complete list', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      held.length = 0;
      q.hostAttached('d1');
      expect(held).toEqual([
        { type: 'chat.queue_held', chats: [{ chatId: 'c1', held: true }], complete: true },
      ]);
      q.hostAttached('other');
      expect(held.at(-1)).toEqual({ type: 'chat.queue_held', chats: [], complete: true });
    });

    test('a failed send is logged, not thrown into the message that caused it', async () => {
      const q = make();
      (q as unknown as { deps: ServerQueueDeps }).deps.sendTo = () => {
        throw new Error('socket closed');
      };
      await hostFrame(q, state('running'));
      expect(() => q.enqueue('srf-1', input('L1'))).not.toThrow();
    });
  });

  test('takes a side-branch or voice-device message like any other', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    expect(q.enqueue('srf-1', input('L1', { branchId: 'b1' }))).toBe(true);
    expect(
      q.enqueue('srf-1', input('L2', { source: { kind: 'voice-device', deviceId: 'k' } } as never)),
    ).toBe(true);
    expect(q.hasWaiting('c1')).toBe(true);
  });

  describe('a host that is away', () => {
    const expiredWith = (): Array<[string, string, number]> => [];

    test('takes the message and holds it, acknowledged to the surface and shown as waiting', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      online = false;
      expect(q.enqueue('srf-1', input('L1'))).toBe(true);
      expect(ids()).toEqual([]);
      expect(q.hasWaiting('c1')).toBe(true);
      expect(injected.map((e) => e.type)).toEqual(['chat.input_ack', 'chat.queued']);
      await markAway(chats, 'd1', 'offline');
      expect(chats.held('c1')?.chatStatus).toMatchObject({ state: 'queued_offline' });
    });

    test('an updating host holds the message the same way and says updating', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      online = false;
      expect(q.enqueue('srf-1', input('L1'))).toBe(true);
      await markAway(chats, 'd1', 'restarting');
      expect(chats.held('c1')?.chatStatus).toMatchObject({
        state: 'queued_offline',
        away: 'restarting',
      });
      expect(q.hasWaiting('c1')).toBe(true);
    });

    test('hands it over when the host is back and speaks for the chat', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2'));
      online = true;
      await observe(chats, hostSnapshot('c1', {}, 'd1'));
      expect(ids()).toEqual(['L1']);
      // The host holds it as a turn before it acknowledges: the next one waits for that turn.
      await observe(
        chats,
        hostSnapshot('c1', { turns: [{ turnId: 't', branchId: 'main' }] }, 'd1'),
      );
      ack(q, 'L1');
      expect(ids()).toEqual(['L1']);
      await observe(chats, hostSnapshot('c1', {}, 'd1'));
      expect(ids()).toEqual(['L1', 'L2']);
    });

    test('drops a message nobody picked up in time, and says so', async () => {
      const expired = expiredWith();
      let now = 1_000;
      const q = make({
        now: () => now,
        expired: (chatId, event, heldAt) => expired.push([chatId, event.localId, heldAt]),
      });
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', input('L1'));
      now += HELD_INPUT_MAX_AGE_MS + 1;
      goesAway(q);
      expect(expired).toEqual([['c1', 'L1', 1_000]]);
      expect(q.hasWaiting('c1')).toBe(false);
      expect(injected.at(-1)).toMatchObject({ type: 'chat.dequeued', localId: 'L1' });
    });

    test('drops what waited too long when the host comes back, instead of delivering it', async () => {
      const expired = expiredWith();
      let now = 1_000;
      const q = make({ now: () => now, expired: (c, e, h) => expired.push([c, e.message, h]) });
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', input('L1'));
      now += HELD_INPUT_MAX_AGE_MS + 1;
      online = true;
      q.gate({ type: 'host.online', hostId: 'd1' } as WireEvent);
      expect(expired).toEqual([['c1', 'text L1', 1_000]]);
      expect(ids()).toEqual([]);
    });

    test('hands a waiting message over when its host comes back', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', input('L1'));
      online = true;
      q.gate({ type: 'host.online', hostId: 'd1' } as WireEvent);
      expect(ids()).toEqual(['L1']);
    });

    test('keeps a message that has not waited long enough', async () => {
      const expired = expiredWith();
      let now = 1_000;
      const q = make({ now: () => now, expired: (c, e, h) => expired.push([c, e.localId, h]) });
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', input('L1'));
      now += HELD_INPUT_MAX_AGE_MS - 1;
      goesAway(q);
      expect(expired).toEqual([]);
      expect(q.hasWaiting('c1')).toBe(true);
    });

    test('holds an edit or a side thread for the host and sends it when the host is back', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      online = false;
      const fork = {
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 3,
        message: 'edited',
        localId: 'E1',
      } as never;
      expect(q.enqueue('srf-1', fork)).toBe(true);
      expect(q.owes('c1')).toBe(true);
      await markAway(chats, 'd1', 'offline');
      expect(chats.held('c1')?.chatStatus).toMatchObject({ state: 'queued_offline' });
      online = true;
      await observe(chats, hostSnapshot('c1', {}, 'd1'));
      expect(sent.map((x) => x.event.type)).toEqual(['chat.fork_request']);
      expect(q.owes('c1')).toBe(false);
    });

    test('lets an edit through at once when the host is here', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      expect(q.enqueue('srf-1', { type: 'chat.side_request', chatId: 'c1' } as never)).toBe(false);
    });

    test('expires a held edit like a held message', async () => {
      const expired = expiredWith();
      let now = 1_000;
      const q = make({ now: () => now, expired: (c, e, h) => expired.push([c, e.message, h]) });
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', {
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 3,
        message: 'edited',
        localId: 'E1',
      } as never);
      now += HELD_INPUT_MAX_AGE_MS + 1;
      goesAway(q);
      expect(expired).toEqual([['c1', 'edited', 1_000]]);
      expect(q.owes('c1')).toBe(false);
    });

    test('forgets what waited for a host that left the account', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      online = false;
      q.enqueue('srf-1', input('L1'));
      q.dropHost('d1');
      expect(q.owes('c1')).toBe(false);
      expect(injected.at(-1)).toMatchObject({ type: 'chat.dequeued', reason: 'cancelled' });
    });
  });

  test('a message the host neither acknowledged nor holds is taken back and sent again', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    expect(ids()).toEqual(['L1']);
    // The host speaks for the chat and holds nothing: it dropped the message.
    await observe(chats, hostSnapshot('c1', {}, 'd1'));
    expect(ids()).toEqual(['L1', 'L1']);
  });

  test('a message the host holds as a turn or owed stays in flight', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    await observe(chats, hostSnapshot('c1', { pending: 1 }, 'd1'));
    expect(ids()).toEqual(['L1']);
  });

  test('a redelivered message is acknowledged again and held once', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    expect(q.enqueue('srf-1', input('L1'))).toBe(true);
    expect(injected.filter((e) => e.type === 'chat.queued')).toHaveLength(1);
    expect(injected.filter((e) => e.type === 'chat.input_ack')).toHaveLength(2);
  });

  test('a redelivery of a message in flight goes to the host again, which answers it', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L1'));
    // Sent again: the host says whether it has it.
    expect(ids()).toEqual(['L1', 'L1']);
    expect(injected.filter((e) => e.type === 'chat.input_ack')).toEqual([]);
  });

  test('releases the next message when the chat goes idle, and the chat reads running throughout', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L2'));
    injected.length = 0;

    await hostFrame(q, state('idle'));
    expect(chats.held('c1')?.chatStatus?.state).toBe('running');
    expect(ids()).toEqual(['L1']);
    expect(sent[0]).toMatchObject({ hostId: 'd1', surfaceId: 'srf-1' });
    expect(injected).toEqual([
      { type: 'chat.dequeued', chatId: 'c1', localId: 'L1', reason: 'running' },
      // L1 is now ahead of it in flight: L2 goes in as its own turn, not at a tool boundary.
      expect.objectContaining({
        type: 'chat.queued',
        localId: 'L2',
        delivery: { when: 'turn', since: expect.any(Number) },
      }),
    ]);

    await hostFrame(q, state('running'));
    ack(q, 'L1');
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1', 'L2']);
    await hostFrame(q, state('running'));
    ack(q, 'L2');
    await hostFrame(q, state('idle'));
    expect(chats.held('c1')?.chatStatus?.state).toBe('idle');
  });

  test('a message the host refuses is no longer in flight', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    q.gate({ type: 'chat.error', chatId: 'c1', rejectedLocalId: 'L1', error: {} } as never);
    expect(q.owes('c1')).toBe(false);
  });

  test('what was in flight to a host that went away is sent again when it is back', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    q.gate({ type: 'host.offline', hostId: 'd1' } as WireEvent);
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1', 'L1']);
  });

  test('a tool-boundary pull takes what is waiting, in order, once, and leaves what is in flight', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L0'));
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L2'));
    expect(q.pull('c1').map((e) => e.localId)).toEqual(['L1', 'L2']);
    expect(q.pull('c1')).toEqual([]);
    expect(q.owes('c1')).toBe(true);
  });

  test('cancel and edit act on what is waiting, not on what is in flight', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L0'));
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    expect(q.edit('c1', 'L0', 'x')).toBe(false);
    expect(q.unqueue('c1', 'L0')).toBe(false);
    expect(q.edit('c1', 'L1', 'edited')).toBe(true);
    expect(injected.at(-1)).toMatchObject({ type: 'chat.queued', message: 'edited' });
    expect(q.unqueue('c1', 'L1')).toBe(true);
    expect(injected.at(-1)).toMatchObject({ type: 'chat.dequeued', reason: 'cancelled' });
  });

  test('editing a waiting message to nothing removes it', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    expect(q.edit('c1', 'L1', '  ')).toBe(true);
    expect(q.hasWaiting('c1')).toBe(false);
  });

  test('send now stops the running turn and sends that message and the ones above it, in order', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L2'));
    q.enqueue('srf-1', input('L3'));
    expect(q.promote('c1', 'L2', 'srf-9')).toBe(true);
    expect(sent.at(-1)).toMatchObject({
      surfaceId: 'srf-9',
      event: { type: 'chat.promote_request', chatId: 'c1', localId: 'L2' },
    });
    await hostFrame(q, state('idle'));
    const handed = sent.filter((s) => s.event.type === 'chat.input').map((s) => s.event);
    expect(handed).toMatchObject([{ localId: 'L1' }, { localId: 'L2' }]);
    // L3 is still waiting here, not handed over.
    expect(q.hasWaiting('c1')).toBe(true);
  });

  test('send now on the first message sends only it; the later ones stay queued', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L2'));
    expect(q.promote('c1', 'L1', 'srf-9')).toBe(true);
    await hostFrame(q, state('idle'));
    const handed = sent.filter((s) => s.event.type === 'chat.input').map((s) => s.event);
    expect(handed).toMatchObject([{ localId: 'L1' }]);
  });

  const bounced = (localId: string, over: Partial<ChatInputEvent> = {}): WireEvent =>
    ({ type: 'host.queue_input', hostId: 'd1', event: input(localId, over) }) as WireEvent;

  test('a turn the host sends back returns to its place and goes again when the chat is free', async () => {
    const q = make();
    await hostFrame(q, state('idle'));
    q.enqueue('srf-1', input('L1'));
    await hostFrame(q, state('running'));
    q.gate(bounced('L1'));
    expect(q.owes('c1')).toBe(true);
    expect(ids()).toEqual(['L1']);
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1', 'L1']);
  });

  test('a turn the host began itself joins the end of the queue and is shown as waiting', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.gate(bounced('G1', { origin: 'machine' }));
    expect(
      injected
        .filter((e) => e.type === 'chat.queued')
        .map((e) => (e as { localId: string }).localId),
    ).toEqual(['L1', 'G1']);
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1']);
    ack(q, 'L1');
    await hostFrame(q, state('running'));
    ack(q, 'G1');
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1', 'G1']);
  });

  test('a tool-boundary pull stops at a turn that needs a run of its own', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('L2', { source: { kind: 'job' } } as never));
    q.enqueue('srf-1', input('L3'));
    expect(q.pull('c1').map((e) => e.localId)).toEqual(['L1']);
    expect(q.pull('c1')).toEqual([]);
  });

  test("a person's Stop drops what agents queued and keeps their own messages", async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    q.enqueue('srf-1', input('M1', { origin: 'machine' }));
    q.dropMachine('c1');
    expect(
      injected
        .filter((e) => e.type === 'chat.dequeued')
        .map((e) => (e as { localId: string }).localId),
    ).toEqual(['M1']);
    expect(q.pull('c1').map((e) => e.localId)).toEqual(['L1']);
  });

  test('holds everything while the host is short of memory, and sends it when it recovers', async () => {
    let critical = true;
    const q = make({ hostCritical: () => critical });
    await hostFrame(q, state('idle'));
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual([]);
    critical = false;
    q.hostHealthChanged('d1');
    expect(ids()).toEqual(['L1']);
  });

  test('tells the notifier a person is waiting when it takes their message', async () => {
    const waiting: string[] = [];
    const q = make({ userWaiting: (chatId) => waiting.push(chatId) });
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    expect(waiting).toEqual(['c1']);
  });

  test('keeps a message when the host cannot be reached at release, and sends it on the next idle', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    online = false;
    await hostFrame(q, state('idle'));
    expect(sent).toEqual([]);
    expect(q.hasWaiting('c1')).toBe(true);
    online = true;
    await hostFrame(q, state('running'));
    await hostFrame(q, state('idle'));
    expect(ids()).toEqual(['L1']);
  });

  test('archiving a chat drops what it was holding', async () => {
    const q = make();
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    await hostFrame(q, state('running', { status: 'archived' }));
    expect(q.owes('c1')).toBe(false);
    expect(injected.at(-1)).toMatchObject({ type: 'chat.dequeued', reason: 'cancelled' });
  });

  test('survives a restart, announcing what it restored and sending in-flight messages again', async () => {
    const first = make();
    await hostFrame(first, state('idle'));
    first.enqueue('srf-1', input('L0'));
    await hostFrame(first, state('running'));
    first.enqueue('srf-1', input('L1'));
    const second = make();
    injected.length = 0;
    await second.restore();
    expect(
      injected
        .filter((e) => e.type === 'chat.queued')
        .map((e) => (e as { localId: string }).localId),
    ).toEqual(['L0', 'L1']);
    expect(second.owes('c1')).toBe(true);
  });

  test('numbers messages from the same count across a restart', async () => {
    const first = make();
    await hostFrame(first, state('running'));
    first.enqueue('srf-1', input('L1'));
    const second = make();
    second.enqueue('srf-1', input('L2'));
    expect(injected.at(-1)).toMatchObject({ queueSeq: 2 });
  });

  test('works with no data directory, and says so when it cannot write or read its file', async () => {
    const warned: string[] = [];
    const noisy = {
      info: () => undefined,
      warn: (_o: unknown, m?: string) => warned.push(String(m)),
      error: () => undefined,
    };
    const mk = (dataDir?: string): ServerQueue =>
      new ServerQueue({
        chats: queueChats(),
        sendTo: () => undefined,
        isOnline: () => true,
        openChats: async () => undefined,
        inject: () => undefined,
        ...(dataDir ? { dataDir } : {}),
        logger: noisy,
      });
    await hostFrame(mk(), state('running'));
    expect(mk().enqueue('srf-1', input('L1'))).toBe(true);
    writeFileSync(join(dir, 'server-queue.json'), '{not json');
    mk(dir);
    expect(warned.join(' ')).toContain('could not read the queue');
    mk(join(dir, 'not', 'a', 'directory')).enqueue('srf-1', input('L9'));
    expect(warned.join(' ')).toContain('could not write the queue');
  });

  test('reads a saved queue that is missing its parts as empty', async () => {
    writeFileSync(join(dir, 'server-queue.json'), '{}');
    const q = make();
    expect(q.owes('c1')).toBe(false);
    await hostFrame(q, state('running'));
    q.enqueue('srf-1', input('L1'));
    expect(injected.at(-1)).toMatchObject({ queueSeq: 1 });
  });

  // spec/02 § Questions are not approvals — a message typed while the agent's
  // question is on screen must reach the host at once (which cancels the
  // question), not wait here for a tool boundary the blocked turn never reaches.
  describe('open AskUserQuestion', () => {
    const asking = (question: boolean): WireEvent => ({
      type: 'host.chat_facts',
      hostId: 'd1',
      chats: [
        {
          chatId: 'c1',
          turns: [{ turnId: 't', branchId: 'main' }],
          requests: [{ id: 'r1', question }],
          pending: 0,
          owed: null,
          retrying: null,
          declaredQuestion: false,
          toolSince: null,
          failed: null,
          accountId: null,
        },
      ],
    });

    test('a message sent while a question is open goes to the host, not the queue', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      await hostFrame(q, asking(true));
      expect(q.enqueue('srf-1', input('L1'))).toBe(false);
      expect(q.owes('c1')).toBe(false);
    });

    test('an ordinary approval does not bypass the queue', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      await hostFrame(q, asking(false));
      expect(q.enqueue('srf-1', input('L1'))).toBe(true);
    });

    test('messages already waiting are handed to the host when a question opens', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2'));
      await hostFrame(q, asking(true));
      expect(ids()).toEqual(['L1', 'L2']);
      expect(q.hasWaiting('c1')).toBe(false);
      expect(injected.filter((e) => e.type === 'chat.dequeued')).toHaveLength(2);
    });
  });

  describe('when a waiting message goes in, as the server states it', () => {
    const turn = { turnId: 't', branchId: 'main' };
    const facts = async (q: ServerQueue, over: Record<string, unknown>): Promise<void> => {
      q.gate(chats.gate(hostSnapshot('c1', over as never, 'd1')));
      await chats.settled();
    };
    const lastQueued = (localId: string): { delivery?: Record<string, unknown> } | undefined =>
      injected.filter((e) => e.type === 'chat.queued' && e.localId === localId).at(-1) as never;

    test('behind a running turn a plain message goes in at the next tool call, one that needs its own turn waits for the turn', async () => {
      const q = make();
      await facts(q, { turns: [turn] });
      q.enqueue('srf-1', input('L1'));
      q.enqueue('srf-1', input('L2', { afterTurn: true } as never));
      q.enqueue('srf-1', input('L3'));
      expect(lastQueued('L1')?.delivery).toMatchObject({ when: 'tool' });
      expect(lastQueued('L2')?.delivery).toMatchObject({ when: 'turn' });
      // Behind a message that needs its own run, nothing goes in at a tool boundary.
      expect(lastQueued('L3')?.delivery).toMatchObject({ when: 'turn' });
    });

    test('an open approval holds it, and the answer to the approval releases it', async () => {
      let clock = 1_000;
      const q = make({ now: () => clock });
      await facts(q, {
        turns: [turn],
        requests: [{ id: 'p', question: false, kind: 'permission' }],
      });
      q.enqueue('srf-1', input('L1'));
      expect(lastQueued('L1')?.delivery).toEqual({
        when: 'held',
        reason: 'approval',
        since: 1_000,
      });
      clock = 2_000;
      await facts(q, { turns: [turn] });
      expect(lastQueued('L1')?.delivery).toEqual({ when: 'tool', since: 2_000 });
    });

    test('a hand-off a message settles does not hold it: it goes to the host, not the queue', async () => {
      const q = make();
      await facts(q, {
        turns: [turn],
        requests: [{ id: 'h', question: false, kind: 'handoff', message: 'cancels' }],
      });
      expect(q.enqueue('srf-1', input('L1'))).toBe(false);
      expect(q.owes('c1')).toBe(false);
    });

    test('a host that is away holds it with that reason', async () => {
      const q = make();
      await facts(q, {});
      online = false;
      chats.connect({ awayOf: () => ({ kind: 'offline', since: 1, hostName: 'Mac' }) });
      q.enqueue('srf-1', input('L1'));
      q.gate({ type: 'host.offline', hostId: 'd1' } as WireEvent);
      expect(lastQueued('L1')?.delivery).toMatchObject({ when: 'held', reason: 'host_away' });
    });

    test('a host short of memory holds it', async () => {
      let critical = true;
      const q = make({ hostCritical: () => critical });
      await facts(q, {});
      q.enqueue('srf-1', input('L1'));
      expect(lastQueued('L1')?.delivery).toMatchObject({ when: 'held', reason: 'memory' });
      critical = false;
      q.hostHealthChanged('d1');
      expect(ids()).toEqual(['L1']);
    });

    test('a provider that cannot take input mid-turn waits for the turn', async () => {
      const q = make();
      await observe(chats, { ...spawned('c1', 'd1'), model: 'gemini-2.5-pro' } as WireEvent);
      await facts(q, { turns: [turn] });
      q.enqueue('srf-1', input('L1'));
      const when = lastQueued('L1')?.delivery?.when;
      expect(['tool', 'turn']).toContain(when);
    });

    test('is part of what a surface that opens the chat later is told', async () => {
      const q = make();
      await facts(q, { turns: [turn] });
      q.enqueue('srf-1', input('L1'));
      const tracker = new QueueTracker({ get: (chatId) => chats.held(chatId) });
      for (const e of injected) tracker.observe(e);
      expect(tracker.snapshot('c1')[0]?.delivery).toMatchObject({ when: 'tool' });
    });
  });

  describe('a queue control the server refuses', () => {
    const refusals = (): unknown[] => injected.filter((e) => e.type === 'chat.queue_refused');

    test('says delivered for a message already handed to the host, to the surface that asked', async () => {
      const q = make();
      await hostFrame(q, state('idle'));
      q.enqueue('srf-1', input('L1'));
      expect(q.unqueue('c1', 'L1')).toBe(false);
      q.refuse('unqueue', 'c1', 'L1', 'srf-9');
      expect(refusals()).toEqual([
        {
          type: 'chat.queue_refused',
          chatId: 'c1',
          localId: 'L1',
          action: 'unqueue',
          reason: 'delivered',
          forSurfaceId: 'srf-9',
        },
      ]);
    });

    test('says delivered for a message taken in at a tool boundary', async () => {
      const q = make();
      await hostFrame(q, state('running'));
      q.enqueue('srf-1', input('L1'));
      q.pull('c1');
      expect(q.promote('c1', 'L1', 'srf-1')).toBe(false);
      q.refuse('promote', 'c1', 'L1', 'srf-1');
      expect(refusals()).toMatchObject([{ action: 'promote', reason: 'delivered' }]);
    });

    test('says unknown for one it never held', () => {
      const q = make();
      expect(q.edit('c1', 'nope', 'x')).toBe(false);
      q.refuse('edit', 'c1', 'nope', 'srf-1');
      expect(refusals()).toMatchObject([{ action: 'edit', reason: 'unknown' }]);
    });
  });
});
