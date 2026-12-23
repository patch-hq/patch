// A new chat made while the link is down or its host is away is one sidebar row under one project, from the
// moment it is made until the server lists it (spec/04 § Spawn, spec/12 § Offline).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { ApiError, api, outbox, pendingChatRow, submitChange, useChatStore } from '@patch/client';
import { groupChats } from '../lib/chatGroups.js';
import { useChatList } from '../lib/chatRows.js';

const spawn = { chatId: 'new-1', hostId: 'd1', folder: '/home/tom/projects/bus' };

beforeEach(() => {
  useChatStore.getState()._reset();
  vi.spyOn(api, 'createChat').mockRejectedValue(
    new ApiError(503, 'x', { error: 'host_offline', message: 'Mac is offline' }),
  );
});

afterEach(() => {
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
  vi.restoreAllMocks();
});

const projects = (rows: ReturnType<typeof useChatList>): string[] =>
  groupChats([...rows]).folders.map(
    (f) => `${f.hostId}:${f.folder}:${f.rows.map((r) => r.chatId).join(',')}`,
  );

describe('a new chat while its host is away', () => {
  it('is one row under one project whether or not the store holds its row', async () => {
    await submitChange('chat.spawn', spawn);
    const list = renderHook(() => useChatList());
    await waitFor(() => expect(list.result.current).toHaveLength(1));
    const alone = projects(list.result.current);
    expect(alone).toEqual(['d1:/home/tom/projects/bus:new-1']);

    useChatStore.getState().adoptRow(pendingChatRow(spawn));
    await waitFor(() => expect(projects(list.result.current)).toEqual(alone));
  });

  it('is never a row without a host: a status frame for it creates nothing', () => {
    useChatStore.getState().applyEvents([
      {
        type: 'chat.state',
        chatId: 'new-1',
        permissionMode: 'auto',
        lastUpdated: 1,
        lastActivityAt: 1,
        chatStatus: { state: 'idle', since: 0 },
      } as never,
    ]);
    expect(Object.keys(useChatStore.getState().chats)).toEqual([]);
  });
});
