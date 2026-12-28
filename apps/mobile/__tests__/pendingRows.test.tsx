// What the person changed and the server has not taken yet, laid over the chat rows
// (spec/12 § Changes held on the device).

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { outbox, submitChange, useChatStore, usePresenceStore } from '@patch/client';
import { ChatRowItem } from '../src/components/ChatRow';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  hasText,
  actAsync,
  flush,
} from './testUtils/render';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { reportHost, seedSettings } from './testUtils/settingsFixtures';
import { sendMessage } from '../src/lib/outbox';
import '../src/stores/pendingRows';

const { refreshRoster } = vi.hoisted(() => ({ refreshRoster: vi.fn() }));
vi.mock('../src/lib/rosterRefresh', () => ({ refreshRoster }));

const createChat = vi.fn();
const spawn = { chatId: 'new1', hostId: 'd1', folder: '/p/one' };

beforeEach(() => {
  seedSettings();
  reportHost('d1', { hostName: 'Mac' });
  resetOutbox();
  refreshRoster.mockReset();
  createChat.mockReset().mockReturnValue(new Promise(() => {}));
  mockClientApi({ createChat });
  useChatStore.getState()._reset();
  usePresenceStore.setState({ connection: 'offline' });
});

const rowNote = (r: ReturnType<typeof renderRN>) => queryHost(r.root, byTestId('row-note-new1'));

describe('a new chat held on the device', () => {
  it('appears in the chat list at once, saying it starts when back online', async () => {
    await submitChange('chat.spawn', spawn);
    expect(useChatStore.getState().chats['new1']?.folder).toBe('/p/one');
    const r = renderRN(<ChatRowItem chatId="new1" />);
    expect(textOf(findHost(r.root, byTestId('row-note-new1')))).toBe(
      "Starts when you're back online",
    );
  });

  it('says Starting… once the link is back', async () => {
    await submitChange('chat.spawn', spawn);
    usePresenceStore.setState({ connection: 'connected' });
    const r = renderRN(<ChatRowItem chatId="new1" />);
    expect(textOf(findHost(r.root, byTestId('row-note-new1')))).toBe('Starting…');
  });

  it('keeps what was written on the row when the server refuses the chat, with the reason and what to do', async () => {
    createChat.mockRejectedValue(new Error('folder_not_found'));
    await submitChange('chat.spawn', spawn);
    await sendMessage('new1', 'fix the build');
    await vi.waitFor(() => expect(outbox.list()[0]?.failure?.message).toBe('Folder not found'));
    const r = renderRN(<ChatRowItem chatId="new1" />);
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('row-note-new1')))).toBe('Not sent: Folder not found');
    // The server's own words are behind Details, closed until asked for.
    expect(() => findHost(r.root, byTestId('row-details-new1'))).toThrow();
    await actAsync(async () =>
      findHost(r.root, byTestId('row-details-toggle-new1')).props.onPress(),
    );
    expect(textOf(findHost(r.root, byTestId('row-details-new1')))).toBe('folder_not_found');
    expect(hasText(r.root, 'fix the build')).toBe(true);
    expect(useChatStore.getState().chats['new1']).toBeDefined();
  });

  it('says an hour that ran out in its own words, without a second Not sent', async () => {
    vi.useFakeTimers();
    try {
      await submitChange('chat.spawn', spawn);
      await vi.advanceTimersByTimeAsync(61 * 60_000);
      const r = renderRN(<ChatRowItem chatId="new1" />);
      expect(textOf(findHost(r.root, byTestId('row-note-new1')))).toBe('Not sent within an hour');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers Send again, which tries it afresh, and Discard, which drops it', async () => {
    createChat.mockRejectedValue(new Error('folder_not_found'));
    await submitChange('chat.spawn', spawn);
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    const r = renderRN(<ChatRowItem chatId="new1" />);
    await actAsync(flush);

    await actAsync(async () =>
      findHost(r.root, byTestId('row-send-again-new1')).props['onPress'](),
    );
    await vi.waitFor(() => expect(createChat).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());

    await actAsync(async () => findHost(r.root, byTestId('row-discard-new1')).props['onPress']());
    expect(outbox.list()).toHaveLength(0);
  });
});

describe('a refused change to a chat the server has', () => {
  it('leaves the row as the server has it, with the line, Send again and Discard', async () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'old1',
        hostId: 'd1',
        name: 'Kept',
        folder: '/p',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      } as never,
    ]);
    const archiveChat = vi.fn().mockRejectedValue(new Error('folder_not_found'));
    mockClientApi({ archiveChat });
    usePresenceStore.setState({ connection: 'connected' });
    await submitChange('chat.archive', { chatId: 'old1', archived: true });
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    const r = renderRN(<ChatRowItem chatId="old1" />);
    await actAsync(flush);
    expect(refreshRoster).toHaveBeenCalled();
    expect(textOf(findHost(r.root, byTestId('row-note-old1')))).toMatch(/^Not sent/);
    await actAsync(async () =>
      findHost(r.root, byTestId('row-send-again-old1')).props['onPress'](),
    );
    await vi.waitFor(() => expect(archiveChat).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(outbox.list()[0]?.failure).toBeDefined());
    await actAsync(async () => findHost(r.root, byTestId('row-discard-old1')).props['onPress']());
    expect(outbox.list()).toHaveLength(0);
  });

  it('brings the server’s row back when its hour runs out, which no event announces', async () => {
    vi.useFakeTimers();
    try {
      await submitChange('chat.archive', { chatId: 'old1', archived: true });
      expect(refreshRoster).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(61 * 60_000);
      expect(refreshRoster).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not ask for the chat list when a message, not a change, is refused', async () => {
    await sendMessage('old1', 'hello');
    const turn = outbox.list()[0]!;
    outbox.refuse('old1', turn.localId, 'Host refused', 'nope');
    await actAsync(flush);
    expect(outbox.list()[0]?.failure).toBeDefined();
    expect(refreshRoster).not.toHaveBeenCalled();
  });
});

describe('a change that is dropped', () => {
  it('asks the server for the chat list again, so its rows come back', async () => {
    await submitChange('chat.pin', { chatId: 'a', pinned: true });
    outbox.discard('a', outbox.list()[0]!.localId);
    expect(refreshRoster).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the server took it', async () => {
    mockClientApi({ pinChat: vi.fn().mockResolvedValue(undefined) });
    usePresenceStore.setState({ connection: 'connected' });
    await submitChange('chat.pin', { chatId: 'a', pinned: true });
    await vi.waitFor(() => expect(outbox.list()).toHaveLength(0));
    expect(refreshRoster).not.toHaveBeenCalled();
  });

  it('leaves no note on a chat nothing is held for', () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'new1',
        hostId: 'd1',
        name: 'Quiet',
        folder: '/p',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        lastUpdated: 1,
      } as never,
    ]);
    expect(rowNote(renderRN(<ChatRowItem chatId="new1" />))).toBeNull();
  });
});
