// lib/unsentNewChat — a chat the new-chat screen created before anything was
// sent into it is deleted once the user leaves it empty, and kept the moment it
// holds anything of theirs (spec/14 § New chat drafts). Driven through the real
// stores; only the REST client is doubled.

import { describe, it, expect, beforeEach, vi } from 'vitest';

import { api as sharedApi } from '@patch/client';

const deleteChat = vi.spyOn(sharedApi, 'deleteChat');

import {
  _resetUnsentNewChats,
  discardUnsentNewChats,
  markUnsentNewChat,
} from '../lib/unsentNewChat.js';
import { newRow, useChatStore, useComposerDraftStore } from '@patch/client';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { clearCalls, seedCall } from './helpers/calls.js';

const ID = 'chat_created_empty';

function created(): void {
  useChatStore.getState().adoptRow(newRow(ID, 'h1', '/home/tom/projects/portfolio'));
  markUnsentNewChat(ID);
}

beforeEach(() => {
  deleteChat.mockReset();
  deleteChat.mockResolvedValue({ ok: true } as never);
  _resetUnsentNewChats();
  useChatStore.getState()._reset();
  useChatStore.getState().show('chat_created_empty');
  useChatStore.setState({ hydrated: true });
  useComposerDraftStore.getState()._reset();
  useComposerAttachmentStore.getState()._reset();
  clearCalls();
  useUiStore.setState({ errors: [] });
});

describe('unsentNewChat', () => {
  it('remembers an empty chat across a restart and removes it once the roster has loaded', async () => {
    created();
    vi.resetModules();
    await import('../clientPlatform.js');
    const fresh = await import('../lib/unsentNewChat.js');
    const fresh$ = await import('@patch/client');
    const store = fresh$.useChatStore;
    const freshDelete = vi.spyOn(fresh$.api, 'deleteChat').mockResolvedValue({ ok: true } as never);
    store.setState({ hydrated: false });
    store.getState().adoptRow(fresh$.newRow(ID, 'h1', '/home/tom/projects/portfolio'));

    fresh.discardUnsentNewChats(new Set());
    expect(freshDelete).not.toHaveBeenCalled();

    store.setState({ hydrated: true });
    fresh.discardUnsentNewChats(new Set());
    await vi.waitFor(() => expect(freshDelete).toHaveBeenCalledWith(ID, expect.anything()));
  });

  it('deletes the chat once the user is somewhere else, and forgets it', async () => {
    created();
    discardUnsentNewChats(new Set(['chat_md']));

    expect(useChatStore.getState().chats[ID]).toBeUndefined();
    await vi.waitFor(() => expect(deleteChat).toHaveBeenCalledWith(ID, expect.anything()));

    discardUnsentNewChats(new Set());
    expect(deleteChat).toHaveBeenCalledTimes(1);
  });

  it('keeps a chat that has only photos attached, and stops watching it', () => {
    created();
    useComposerAttachmentStore.setState({
      byKey: {
        [ID]: [
          { key: 'a1', name: 'p.jpg', kind: 'image', mimeType: 'image/jpeg', status: 'uploaded' },
        ],
      },
    });
    discardUnsentNewChats(new Set(['chat_md']));

    expect(useChatStore.getState().chats[ID]).toBeDefined();
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it('leaves the chat alone while it is the one on screen', () => {
    created();
    discardUnsentNewChats(new Set([ID]));

    expect(useChatStore.getState().chats[ID]).toBeDefined();
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it('keeps a chat that has a message in it, and stops watching it', () => {
    created();
    useChatStore.getState().addLocalMessage(ID, 'hello', 'l1');
    discardUnsentNewChats(new Set(['chat_md']));
    useChatStore.getState().removeChat(ID);
    useChatStore.getState().adoptRow(newRow(ID, 'h1', '/home/tom/projects/portfolio'));
    discardUnsentNewChats(new Set(['chat_md']));

    expect(deleteChat).not.toHaveBeenCalled();
  });

  it('keeps a chat with unsent words in its composer', () => {
    created();
    useComposerDraftStore.getState().setDraft(ID, 'half a thought');
    discardUnsentNewChats(new Set(['chat_md']));

    expect(useChatStore.getState().chats[ID]).toBeDefined();
    expect(deleteChat).not.toHaveBeenCalled();
  });

  it('waits while a call is running on it, then deletes it if the call left nothing', async () => {
    created();
    seedCall(ID);
    discardUnsentNewChats(new Set(['chat_md']));
    expect(deleteChat).not.toHaveBeenCalled();

    clearCalls();
    discardUnsentNewChats(new Set(['chat_md']));
    await vi.waitFor(() => expect(deleteChat).toHaveBeenCalledWith(ID, expect.anything()));
  });
});
