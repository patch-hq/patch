// The server's record of what each chat is holding behind a running turn
// (spec/04 § Message queueing). The host announces it live only, so this is
// what lets a surface that connects later see it.

import { describe, test, expect, beforeEach } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import type { ChatState } from '../src/chat-state.js';
import { stateRig } from './helpers/chat-state-rig.js';
import { observe } from './helpers/observe.js';
import { QueueTracker } from '../src/queue-tracker.js';

const logger = pino({ level: 'silent' });

const queued = (chatId: string, localId: string, queueSeq: number, message = localId): WireEvent =>
  ({ type: 'chat.queued', chatId, localId, message, queueSeq }) as WireEvent;

describe('QueueTracker', () => {
  let chats: ChatState;
  let tracker: QueueTracker;

  beforeEach(async () => {
    chats = (await stateRig({ logger })).state;
    tracker = new QueueTracker({ get: (chatId) => chats.held(chatId) });
  });

  const feed = async (e: WireEvent): Promise<void> => {
    await observe(chats, e);
    tracker.observe(e);
  };

  test('holds waiting messages in queue order', async () => {
    await feed(queued('c1', 'b', 2));
    await feed(queued('c1', 'a', 1));
    expect(tracker.snapshot('c1').map((q) => q.localId)).toEqual(['a', 'b']);
  });

  test('an edited message keeps its place and takes the new text', async () => {
    await feed(queued('c1', 'a', 1, 'first'));
    await feed(queued('c1', 'a', 1, 'edited'));
    expect(tracker.snapshot('c1')).toEqual([
      { type: 'chat.queued', chatId: 'c1', localId: 'a', message: 'edited', queueSeq: 1 },
    ]);
  });

  test('a surface that opens the chat later still learns which card a waiting message answers', async () => {
    const answers = { decisionId: 'k1' };
    await feed({ ...queued('c1', 'a', 1), answers } as WireEvent);
    expect(tracker.snapshot('c1')).toEqual([expect.objectContaining({ localId: 'a', answers })]);
  });

  test.each(['running', 'cancelled'] as const)(
    'a message dequeued as %s is no longer waiting',
    async (reason) => {
      await feed(queued('c1', 'a', 1));
      await feed(queued('c1', 'b', 2));
      await feed({ type: 'chat.dequeued', chatId: 'c1', localId: 'a', reason } as WireEvent);
      expect(tracker.snapshot('c1').map((q) => q.localId)).toEqual(['b']);
    },
  );

  test('the persisted copy of the message releases it even if the dequeue was missed', async () => {
    await feed(queued('c1', 'a', 1));
    await feed({
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'a',
      seq: 3,
      localId: 'a',
    } as WireEvent);
    expect(tracker.snapshot('c1')).toEqual([]);
  });

  test('an agent message does not release a waiting one', async () => {
    await feed(queued('c1', 'a', 1));
    await feed({
      type: 'chat.message',
      chatId: 'c1',
      role: 'assistant',
      content: 'hi',
      seq: 3,
      localId: 'a',
    } as WireEvent);
    expect(tracker.snapshot('c1')).toHaveLength(1);
  });

  test('a chat that goes idle holds nothing', async () => {
    await feed(queued('c1', 'a', 1));
    await feed({
      type: 'chat.state',
      chatId: 'c1',
      hostId: 'd1',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      folder: '/w',
      lastUpdated: 0,
      seq: 2,
      ts: 0,
    } as WireEvent);
    expect(tracker.snapshot('c1')).toEqual([]);
  });

  test("a host going offline drops only that host's queues", async () => {
    await feed({
      type: 'chat.spawned',
      chatId: 'c1',
      hostId: 'd1',
      folder: '/a',
      seq: 1,
      ts: 0,
    } as WireEvent);
    await feed({
      type: 'chat.spawned',
      chatId: 'c2',
      hostId: 'd2',
      folder: '/b',
      seq: 1,
      ts: 0,
    } as WireEvent);
    await feed(queued('c1', 'a', 1));
    await feed(queued('c2', 'b', 1));
    await feed({ type: 'host.offline', hostId: 'd1' } as WireEvent);
    expect(tracker.snapshot('c1')).toEqual([]);
    expect(tracker.snapshot('c2')).toHaveLength(1);
  });
});
