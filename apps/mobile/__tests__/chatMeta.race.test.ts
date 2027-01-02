// lib/chatMeta.ts — an optimistic write that is refused must not undo a LATER
// write the server accepted.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { rowFromServer, useChatStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { writeReminder } from '../src/lib/chatMeta';
import { api } from '../src/api/rest';

vi.mock('../src/api/rest', () => ({
  api: { setReminder: vi.fn() },
}));

const chat = () => useChatStore.getState().chats['c1']!;

function deferred<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: Error): void } {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
  useUiStore.setState({ errors: [] } as never);
  useChatStore.getState().hydrate([
    rowFromServer({
      chatId: 'c1',
      name: 'Chat',
      hostId: 'd1',
      folder: '/f',
      chatStatus: { state: 'idle', since: 0 },
      permissionMode: 'auto',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      pendingWake: null,
      snoozedUntil: null,
      reminder: 'original',
    }),
  ]);
});

describe('chatMeta optimistic writes', () => {
  it('a reminder write refused late does not put back the value a newer accepted write replaced', async () => {
    const first = deferred<unknown>();
    vi.mocked(api.setReminder).mockReturnValueOnce(first.promise as never);
    vi.mocked(api.setReminder).mockResolvedValueOnce(undefined as never);

    const a = writeReminder('c1', 'a');
    await writeReminder('c1', 'b');
    first.reject(new Error('timeout'));
    await a;

    expect(chat().reminder).toBe('b');
  });

  it('a refused write with nothing newer still reverts and says so', async () => {
    vi.mocked(api.setReminder).mockRejectedValueOnce(new Error('no'));
    await writeReminder('c1', null);
    expect(chat().reminder).toBe('original');
    expect(useUiStore.getState().errors.length).toBe(1);
  });
});
