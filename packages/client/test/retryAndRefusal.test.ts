// Retrying a sent message re-runs its turn once per press, and a message the host refuses after the server
// took it stays visibly failed in the transcript (spec/12 § Guaranteed input delivery).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  observeDelivery,
  outbox,
  retryTurn,
  sendAgain,
  sendTurn,
  useChatStore,
  usePresenceStore,
} from '../src/index.js';
import { linkSuspect } from '../src/rest/hold.js';
import { seedChats } from '../src/testing/seedChats.js';
import { memory, wire } from './memory.js';

const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0);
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
        localId: 'retry-4-1',
        retryOfSeq: 4,
        attachments: [ref],
      },
    ]);
  });

  const row = () => useChatStore.getState().timelines['c1']!.find((e) => e.seq === 4)!;
  const pendingAttempts = () => (row().attempts ?? []).filter((a) => a.pending).length;
  const user = () =>
    useChatStore
      .getState()
      .applyEvents([
        {
          type: 'chat.message',
          chatId: 'c1',
          role: 'user',
          content: 'again',
          seq: 4,
          createdAt: 1,
        } as never,
      ]);

  it('is one turn however often it is pressed before the server answers, reading the live row each time', async () => {
    user();
    for (let i = 0; i < 5; i++) await retryTurn('c1', row());
    await settle();
    expect(outbox.turns().map((e) => e.localId)).toEqual(['retry-4-1']);
    expect(pendingAttempts()).toBe(1);
  });

  it('sends the same id when pressed after the ack but before the record shows the attempt', async () => {
    user();
    await retryTurn('c1', row());
    await settle();
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId: 'retry-4-1' } as WireEvent);
    expect(outbox.turns()).toEqual([]);
    await retryTurn('c1', row());
    await settle();
    expect((wire.sent as Array<{ localId: string }>).map((e) => e.localId)).toEqual([
      'retry-4-1',
      'retry-4-1',
    ]);
    expect(pendingAttempts()).toBe(1);
  });

  it('takes the next id once the record shows the attempt', async () => {
    user();
    await retryTurn('c1', row());
    useChatStore
      .getState()
      .applyEvents([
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
    expect(row().attempts?.map((a) => a.pending ?? false)).toEqual([false, false]);
    await retryTurn('c1', row());
    expect(outbox.turns().map((e) => e.localId)).toContain('retry-4-2');
  });

  it('gives the same id again after a retry was refused', async () => {
    user();
    await retryTurn('c1', row());
    await settle();
    observeDelivery({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'folder_not_found', message: 'x' },
      rejectedLocalId: 'retry-4-1',
    } as WireEvent);
    expect(pendingAttempts()).toBe(0);
    await retryTurn('c1', row());
    expect(outbox.turns().map((e) => e.localId)).toEqual(['retry-4-1']);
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
    expect(rows().some((e) => e.localId === localId)).toBe(true);
    expect(rows().some((e) => e.kind === 'error' && e.errorCode === code)).toBe(true);
  });
});
