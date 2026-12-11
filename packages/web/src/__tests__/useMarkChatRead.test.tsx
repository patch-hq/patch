// spec/14 § Mark-as-read — a chat on screen, in a visible window, is read on the server once per newest message.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { api } from '../api/rest.js';
import { useMarkChatRead } from '../chat/useMarkChatRead.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { emptyRow } from '../stores/chat/rows.js';
import { serverRead } from './helpers/readMark.js';

vi.mock('../api/rest.js', () => ({
  api: { readChats: vi.fn() },
}));

const readChats = vi.mocked(api.readChats);

function seed(extra: object): void {
  useChatStore.setState({ chats: { c1: { ...emptyRow('c1', '/p'), ...extra } } });
}

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
};

beforeEach(() => {
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] } as never);
  readChats.mockReset();
  readChats.mockImplementation(async (ids) => {
    for (const id of ids) serverRead(id);
    return { done: ids.length, skipped: [] };
  });
});

afterEach(() => {
  cleanup();
  setHidden(false);
});

describe('useMarkChatRead', () => {
  it('clears a chat whose newest message has not loaded yet with one open', async () => {
    seed({ lastMessageSeq: 7, readSeq: 2, lastSeq: 0 });
    renderHook(() => useMarkChatRead('c1'));
    await act(async () => {});
    expect(readChats).toHaveBeenCalledTimes(1);
    expect(readChats).toHaveBeenCalledWith(['c1']);
    // The history then arrives: the same newest message, nothing more to read.
    await act(async () => {
      useChatStore.getState().applyEvent({
        type: 'chat.message',
        chatId: 'c1',
        role: 'assistant',
        content: 'hi',
        seq: 7,
      });
    });
    expect(useChatStore.getState().chats['c1']!.readSeq).toBe(7);
    expect(readChats).toHaveBeenCalledTimes(1);
  });

  it('does not ask for a chat that is already read', async () => {
    seed({ lastMessageSeq: 7, readSeq: 7 });
    renderHook(() => useMarkChatRead('c1'));
    await act(async () => {});
    expect(readChats).not.toHaveBeenCalled();
  });

  it('reads again for a message that arrives while the chat is watched', async () => {
    seed({ lastMessageSeq: 7, readSeq: 7 });
    renderHook(() => useMarkChatRead('c1'));
    await act(async () => {
      useChatStore.getState().patchRow('c1', { lastMessageSeq: 9 });
    });
    expect(readChats).toHaveBeenCalledTimes(1);
  });

  it('makes one call while the first is still in flight', async () => {
    readChats.mockReturnValue(new Promise(() => {}));
    seed({ lastMessageSeq: 7, readSeq: 2 });
    const { rerender } = renderHook(() => useMarkChatRead('c1'));
    rerender();
    await act(async () => {
      useChatStore.getState().patchRow('c1', { lastUpdated: 5 });
    });
    expect(readChats).toHaveBeenCalledTimes(1);
  });

  it('waits for the window to be visible, then reads', async () => {
    setHidden(true);
    seed({ lastMessageSeq: 7, readSeq: 2 });
    renderHook(() => useMarkChatRead('c1'));
    await act(async () => {});
    expect(readChats).not.toHaveBeenCalled();
    setHidden(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(readChats).toHaveBeenCalledTimes(1);
  });

  it('shows a failed call', async () => {
    readChats.mockRejectedValue(new Error('offline'));
    seed({ lastMessageSeq: 7, readSeq: 2 });
    renderHook(() => useMarkChatRead('c1'));
    await act(async () => {});
    expect(useUiStore.getState().errors[0]?.detail).toBe('offline');
  });
});
