// A bulk archive that would stop open goals says so once, naming how many (spec/04 § Goals).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { bulkChats } from '../src/lib/bulkChats';
import { clearDeviceCopies, useChatStore } from '@patch/client';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { goalSetFixture } from './testUtils/goalSet';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';

const { queryChatsSpy, bulkChatsSpy } = vi.hoisted(() => ({
  queryChatsSpy: vi.fn(),
  bulkChatsSpy: vi.fn(),
}));
vi.mock('../src/api/rest', async (orig) => ({
  ...(await orig<typeof import('../src/api/rest')>()),
  api: { queryChats: queryChatsSpy, bulkChats: bulkChatsSpy },
}));

const archiveChatSpy = vi.fn().mockResolvedValue({ ok: true });
const QUERY = { section: 'active' } as const;

beforeEach(() => {
  resetOutbox();
  clearDeviceCopies();
  archiveChatSpy.mockClear();
  mockClientApi({ archiveChat: archiveChatSpy });
  __clearLastAlert();
  queryChatsSpy.mockReset();
  bulkChatsSpy.mockReset().mockResolvedValue({ done: 2, skipped: [] });
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    { chatId: 'a', name: 'A', status: 'active', goalSet: goalSetFixture() },
    { chatId: 'b', name: 'B', status: 'active', goalSet: null },
  ] as never);
});

const press = (text: string): void => {
  __getLastAlert()!.buttons!.find((b) => b.text === text)!.onPress!();
};

describe('bulk archive and open goals', () => {
  it('by ids: one confirm names the goal chats, then archives', async () => {
    const done = bulkChats('archive', { ids: ['a', 'b'] });
    await vi.waitFor(() => expect(__getLastAlert()).not.toBeNull());
    expect(__getLastAlert()!.message).toContain('1 chat with an open goal');
    expect(bulkChatsSpy).not.toHaveBeenCalled();
    press('Archive');
    expect(await done).toBe(true);
    expect(bulkChatsSpy).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(archiveChatSpy).toHaveBeenCalledTimes(2));
  });

  it('by ids: no open goal archives without asking', async () => {
    expect(await bulkChats('archive', { ids: ['b'] })).toBe(true);
    expect(__getLastAlert()).toBeNull();
  });

  it('by query: the count question carries the goal warning; deselected chats are not counted', async () => {
    queryChatsSpy.mockResolvedValue({
      chats: [
        { chatId: 'a', goalSet: goalSetFixture() },
        { chatId: 'x', goalSet: goalSetFixture() },
        { chatId: 'b', goalSet: null },
      ],
      total: 3,
      nextCursor: null,
    });
    const done = bulkChats('archive', { query: QUERY, except: ['x'], expectedTotal: 3 });
    await vi.waitFor(() => expect(__getLastAlert()).not.toBeNull());
    expect(__getLastAlert()!.title).toBe('Archive 2 chats?');
    expect(__getLastAlert()!.message).toContain('1 chat with an open goal');
    press('Cancel');
    expect(await done).toBe(false);
    expect(bulkChatsSpy).not.toHaveBeenCalled();
  });

  it('other actions never ask about goals', async () => {
    expect(await bulkChats('hide', { ids: ['a'] })).toBe(true);
    expect(__getLastAlert()).toBeNull();
  });
});
