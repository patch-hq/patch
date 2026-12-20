// Owns the server-held drafts: the composer's per chat and the new-chat ones, with their attachments.

import type { Connection } from '../connection/connection.js';
import { draftsPlatform } from '../platform.js';
import { useComposerDraftStore } from './composerDraftStore.js';
import { useNewChatDraftStore } from './newChatDraftStore.js';

export function registerDraftEvents(conn: Connection): void {
  const composer = () => useComposerDraftStore.getState();
  const newChat = () => useNewChatDraftStore.getState();
  const attachments = () => draftsPlatform().attachments.getState();

  // Every draft the server never confirmed (typed offline, or a save that failed in flight) is sent again once the link is back.
  conn.onLink({
    authenticated: () => {
      composer().resendPendingOnReconnect();
      newChat().resendPendingOnReconnect();
    },
  });

  conn.own('composer_draft.list', (e) => composer().applyDraftList(e.drafts));
  conn.own('composer_draft.updated', (e) =>
    composer().applyDraftUpdated(e.chatId, e.text, e.updatedAt),
  );
  conn.own('composer_draft.cleared', (e) => composer().applyDraftCleared(e.chatId, e.updatedAt));
  conn.own('composer_draft.attachments_list', (e) =>
    attachments().applyList(
      e.drafts.map((d) => ({ draftKey: d.chatId, attachments: d.attachments })),
      'chat',
    ),
  );
  conn.own('composer_draft.attachments_changed', (e) =>
    attachments().applyAttachmentsChanged(e.chatId, e.attachments),
  );

  conn.own('new_chat_draft.list', (e) => newChat().applyList(e.drafts));
  conn.own('new_chat_draft.updated', (e) => newChat().applyUpdated(e.draft, e.updatedAt));
  conn.own('new_chat_draft.removed', (e) => newChat().applyRemoved(e.id, e.updatedAt));
  conn.own('new_chat_draft.attachments_list', (e) =>
    attachments().applyList(
      e.drafts.map((d) => ({ draftKey: d.id, attachments: d.attachments })),
      'new-chat-draft',
    ),
  );
  conn.own('new_chat_draft.attachments_changed', (e) =>
    attachments().applyAttachmentsChanged(e.id, e.attachments),
  );
}
