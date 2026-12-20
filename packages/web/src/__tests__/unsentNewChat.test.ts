// lib/unsentNewChat — a chat the new-chat screen created before anything was
// sent into it is deleted once the user leaves it empty, and kept the moment it
// holds anything of theirs (spec/14 § New chat drafts). Driven through the real
// stores; only the REST client is doubled.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const deleteChat = vi.fn(async (_chatId: string) => ({ ok: true as const }));
vi.mock('../api/rest.js', () => ({ api: { deleteChat: (id: string) => deleteChat(id) } }));

import {
  _resetUnsentNewChats,
  discardUnsentNewChats,
  markUnsentNewChat,
} from '../lib/unsentNewChat.js';
import { useChatStore, useComposerDraftStore } from '@patch/client';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { clearCalls, seedCall } from './helpers/calls.js';

const ID = 'chat_created_empty';

function created(): void {
  useChatStore.getState().ensureChat(ID, '/home/tom/projects/portfolio');
  markUnsentNewChat(ID);
}

beforeEach(() => {
  deleteChat.mockClear();
  deleteChat.mockImplementation(async () => ({ ok: true as const }));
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
    const store = (await import('@patch/client')).useChatStore;
    store.setState({ hydrated: false });
    store.getState().ensureChat(ID, '/home/tom/projects/portfolio');

    fresh.discardUnsentNewChats(new Set());
    expect(deleteChat).not.toHaveBeenCalled();

    store.setState({ hydrated: true });
    fresh.discardUnsentNewChats(new Set());
    expect(deleteChat).toHaveBeenCalledWith(ID);
  });

  it('deletes the chat once the user is somewhere else, and forgets it', () => {
    created();
    discardUnsentNewChats(new Set(['chat_md']));

    expect(useChatStore.getState().chats[ID]).toBeUndefined();
    expect(deleteChat).toHaveBeenCalledWith(ID);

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
    useChatStore.getState().addLocalMessage(ID, 'hello', 'l1', '/home/tom/projects/portfolio');
    discardUnsentNewChats(new Set(['chat_md']));
    useChatStore.getState().removeChat(ID);
    useChatStore.getState().ensureChat(ID, '/home/tom/projects/portfolio');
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

  it('waits while a call is running on it, then deletes it if the call left nothing', () => {
    created();
    seedCall(ID);
    discardUnsentNewChats(new Set(['chat_md']));
    expect(deleteChat).not.toHaveBeenCalled();

    clearCalls();
    discardUnsentNewChats(new Set(['chat_md']));
    expect(deleteChat).toHaveBeenCalledWith(ID);
  });

  it('logs it when the server refuses the delete', async () => {
    deleteChat.mockImplementation(async () => {
      throw new Error('server down');
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    created();
    discardUnsentNewChats(new Set(['chat_md']));
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith('empty new chat removal:', 'server down'),
    );
    logged.mockRestore();
  });
});
