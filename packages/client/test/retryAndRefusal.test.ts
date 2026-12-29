// Retrying a sent message re-runs its turn once per press, and a message the host refuses after the server
// took it stays visibly failed in the transcript (spec/12 § Guaranteed input delivery).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  observeDelivery,
  outbox,
  retryTurn,
  sendAgain,
  sendRefusedAgain,
  sendTurn,
  useChatStore,
  usePresenceStore,
} from '../src/index.js';
import { linkSuspect } from '../src/rest/hold.js';
import { seedChats } from '../src/testing/seedChats.js';
import { memory, wire } from './memory.js';

const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};
const ref = { id: 'a1', name: 'a.png', mimeType: 'image/png', kind: 'image' as const };

beforeEach(() => {
  vi.useFakeTimers();
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  useChatStore.setState({ timelines: {} });
  seedChats({ c1: { chatId: 'c1', hostId: 'h' } as never });
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
  wire.sent = [];
});
afterEach(() => vi.useRealTimers());

describe('Retry on a message that was sent', () => {
  it('runs its turn again with the attachments it had, under an id its bubble gives', async () => {
    await retryTurn('c1', { seq: 4, content: 'again', attachments: [ref] });
    await settle();
    expect(wire.sent).toMatchObject([
      {
        type: 'chat.input',
        chatId: 'c1',
        message: 'again',
        localId: expect.any(String),
        retryOfSeq: 4,
        attachments: [ref],
      },
    ]);
  });

  const live = () => useChatStore.getState().timelines['c1']!.find((e) => e.seq === 4)!;
  const row = () => ({ ...live(), seq: 4 });
  const pendingAttempts = () => (live().attempts ?? []).filter((a) => a.pending).length;
  const user = () =>
    useChatStore.getState().applyEvents([
      {
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: 'again',
        seq: 4,
        createdAt: 1,
      } as never,
    ]);

  const ids = () => (wire.sent as Array<{ localId: string }>).map((e) => e.localId);
  const ack = (localId: string) =>
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);

  it('runs a message that was only attachments again with no words', async () => {
    await retryTurn('c1', { seq: 4, attachments: [ref] });
    await settle();
    expect(wire.sent).toMatchObject([{ type: 'chat.input', message: '', attachments: [ref] }]);
  });

  it('is one turn however often it is pressed before the server answers, reading the live row each time', async () => {
    user();
    for (let i = 0; i < 5; i++) await retryTurn('c1', row());
    await settle();
    expect(outbox.turns()).toHaveLength(1);
    expect(new Set(ids()).size).toBe(1);
    expect(pendingAttempts()).toBe(1);
  });

  it('sends the same id when pressed after the ack but before the record shows the attempt', async () => {
    user();
    await retryTurn('c1', row());
    await settle();
    const [id] = ids();
    ack(id!);
    expect(outbox.turns()).toEqual([]);
    await retryTurn('c1', row());
    await settle();
    expect(ids()).toEqual([id, id]);
    expect(pendingAttempts()).toBe(1);
  });

  it('is a new turn under a new id once the record shows the attempt', async () => {
    user();
    await retryTurn('c1', row());
    const [id] = ids();
    useChatStore.getState().applyEvents([
      {
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: 'again',
        seq: 7,
        retryOfSeq: 4,
        createdAt: 2,
      } as never,
    ]);
    expect(live().attempts?.map((a) => a.pending ?? false)).toEqual([false, false]);
    ack(id!);
    await retryTurn('c1', row());
    await settle();
    expect(new Set(ids()).size).toBe(2);
  });

  it('keeps a refused retry pending, held with its reason; the next press sends the same id again', async () => {
    user();
    await retryTurn('c1', row());
    await settle();
    const [id] = ids();
    observeDelivery({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'folder_not_found', message: 'x' },
      rejectedLocalId: id,
    } as WireEvent);
    expect(outbox.turn('c1', id!)?.failure).toBeDefined();
    expect(pendingAttempts()).toBe(1);
    await retryTurn('c1', row());
    await settle();
    expect(new Set(ids())).toEqual(new Set([id]));
    expect(outbox.turns()).toHaveLength(1);
  });

  it('gives a stuck retry and the message behind it a way out: Discard frees the lane', async () => {
    user();
    await retryTurn('c1', row());
    await settle();
    const [id] = ids();
    outbox.refuse('c1', id!, 'no');
    const later = (await sendTurn({ chatId: 'c1', text: 'later', files: [] }))!;
    await settle();
    expect(ids()).not.toContain(later);
    outbox.discard('c1', id!);
    await settle();
    expect(ids()).toContain(later);
    expect(pendingAttempts()).toBe(0);
  });

  describe.each([
    ['it is discarded', (id: string) => outbox.discard('c1', id)],
    [
      'it is withdrawn while queued (Stop)',
      (id: string) => {
        ack(id);
        observeDelivery({
          type: 'chat.dequeued',
          chatId: 'c1',
          localId: id,
          reason: 'cancelled',
        } as WireEvent);
      },
    ],
  ])('when %s', (_why, end) => {
    it('ends the pending attempt, and the next Retry sends a new turn', async () => {
      user();
      await retryTurn('c1', row());
      await settle();
      const [first] = ids();
      end(first!);
      expect(pendingAttempts()).toBe(0);
      wire.sent = [];
      await retryTurn('c1', row());
      await settle();
      expect(ids()).toHaveLength(1);
      expect(ids()[0]).not.toBe(first);
      expect(pendingAttempts()).toBe(1);
    });
  });

  it('when the chat is cleared the pending attempt goes with the row, and the next Retry sends a new turn', async () => {
    user();
    await retryTurn('c1', row());
    await settle();
    const [first] = ids();
    ack(first!);
    useChatStore.getState().clearTimeline('c1');
    user();
    expect(pendingAttempts()).toBe(0);
    wire.sent = [];
    await retryTurn('c1', row());
    await settle();
    expect(ids()).toHaveLength(1);
    expect(ids()[0]).not.toBe(first);
    expect(pendingAttempts()).toBe(1);
  });
});

describe('Retry on a message still being sent', () => {
  it('sends the same id again, however often it is pressed, and asks the link to prove itself', async () => {
    const localId = (await sendTurn({ chatId: 'c1', text: 'hi', files: [] }))!;
    await settle();
    const probe = vi.fn();
    const off = linkSuspect.subscribe(probe);
    sendAgain('c1', localId);
    sendAgain('c1', localId);
    off();
    expect(probe).toHaveBeenCalledTimes(2);
    expect((wire.sent as Array<{ localId: string }>).map((e) => e.localId)).toEqual([
      localId,
      localId,
      localId,
    ]);
    expect(outbox.turns()).toHaveLength(1);
  });
});

describe('a message the host refuses after the server took it', () => {
  const apply = (event: Record<string, unknown>) =>
    useChatStore.getState().applyEvents([{ type: 'chat.error', chatId: 'c1', ...event } as never]);
  const rows = () => useChatStore.getState().timelines['c1'] ?? [];

  it.each([
    ['the folder is gone', 'folder_not_found'],
    ['the provider is signed out', 'claude_oauth_missing'],
  ])('stays failed in the transcript when %s', async (_why, code) => {
    const localId = (await sendTurn({ chatId: 'c1', text: 'hi', files: [] }))!;
    await settle();
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    expect(outbox.list()).toEqual([]);
    expect(
      observeDelivery({
        type: 'chat.error',
        chatId: 'c1',
        error: { code, message: 'nope' },
        seq: 5,
        rejectedLocalId: localId,
      } as WireEvent),
    ).toBeUndefined();
    apply({ error: { code, message: 'nope' }, seq: 5, rejectedLocalId: localId });
    expect(rows().find((e) => e.localId === localId)).toMatchObject({ refused: { code } });
    expect(rows().some((e) => e.kind === 'error')).toBe(false);
  });

  it('is still a restricted run’s words when it is sent again', async () => {
    const localId = (await sendTurn({ chatId: 'c1', text: 'Yes', files: [], restricted: true }))!;
    await settle();
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    apply({ error: { code: 'x', message: 'nope' }, seq: 5, rejectedLocalId: localId });
    await sendRefusedAgain('c1', localId);
    await settle();
    expect(wire.sent).toMatchObject([
      { message: 'Yes', restricted: true },
      { message: 'Yes', restricted: true },
    ]);
  });
});
