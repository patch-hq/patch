import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerDraftEvents,
  useComposerDraftStore,
  useNewChatDraftStore,
  DRAFT_SEND_DEBOUNCE_MS,
} from '../../src/index.js';
import { harness } from '../connection/support.js';
import { attachments, memory, wire } from '../memory.js';

const ref = (id: string) => ({
  id,
  name: id,
  kind: 'file' as const,
  mimeType: 'text/plain',
  url: `/u/${id}`,
});
const keys = (draftKey: string) =>
  (attachments.useComposerAttachmentStore.getState().byKey[draftKey] ?? []).map((a) => a.key);

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  useComposerDraftStore.getState()._reset();
  useNewChatDraftStore.getState()._reset();
});

describe('draft events', () => {
  const connected = () => {
    const h = harness();
    registerDraftEvents(h.conn);
    return { h, socket: h.greeted() };
  };

  it('owns every composer draft event', () => {
    const { socket } = connected();
    socket.receive({
      type: 'composer_draft.list',
      drafts: [{ chatId: 'a', text: 'listed', updatedAt: 1 }],
    });
    socket.receive({ type: 'composer_draft.updated', chatId: 'b', text: 'live', updatedAt: 2 });
    socket.receive({ type: 'composer_draft.updated', chatId: 'a', text: 'edited', updatedAt: 3 });
    socket.receive({ type: 'composer_draft.cleared', chatId: 'a', updatedAt: 4 });
    expect(useComposerDraftStore.getState().drafts).toEqual({ b: 'live' });
    socket.receive({
      type: 'composer_draft.attachments_list',
      drafts: [{ chatId: 'b', attachments: [ref('x')], updatedAt: 1 }],
    });
    socket.receive({
      type: 'composer_draft.attachments_changed',
      chatId: 'b',
      attachments: [ref('x'), ref('y')],
      updatedAt: 2,
    });
    expect(keys('b')).toEqual(['x', 'y']);
  });

  it('owns every new-chat draft event', () => {
    const { socket } = connected();
    socket.receive({
      type: 'new_chat_draft.list',
      drafts: [{ id: 'a', folder: '', text: 'listed', updatedAt: 1 }],
    });
    socket.receive({
      type: 'new_chat_draft.updated',
      draft: { id: 'b', folder: '', text: 'live' },
      updatedAt: 2,
    });
    socket.receive({ type: 'new_chat_draft.removed', id: 'a', updatedAt: 3 });
    expect(Object.keys(useNewChatDraftStore.getState().drafts)).toEqual(['b']);
    socket.receive({
      type: 'new_chat_draft.attachments_list',
      drafts: [{ id: 'b', attachments: [ref('x')], updatedAt: 1 }],
    });
    socket.receive({
      type: 'new_chat_draft.attachments_changed',
      id: 'b',
      attachments: [ref('x'), ref('y')],
      updatedAt: 2,
    });
    expect(keys('b')).toEqual(['x', 'y']);
  });

  it('sends again, once the link is up, every draft the server never confirmed', () => {
    wire.down = true;
    useComposerDraftStore.getState().setDraft('c', 'typed offline');
    const id = useNewChatDraftStore.getState().create();
    useNewChatDraftStore.getState().update(id, { text: 'new chat offline' });
    vi.advanceTimersByTime(DRAFT_SEND_DEBOUNCE_MS);
    wire.down = false;
    connected();
    expect(wire.sent.map((e) => e.type).sort()).toEqual([
      'composer_draft.set',
      'new_chat_draft.set',
    ]);
  });
});
