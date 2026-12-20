// Owns the server-held drafts: the composer's per chat, and the new-chat ones, with their attachments.

import type { Connection } from '@patch/client';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useDraftStore } from '../stores/draftStore.js';

export function registerDraftEvents(conn: Connection): void {
  const composer = () => useComposerDraftStore.getState();
  const newChat = () => useDraftStore.getState();
  const attachments = () => useComposerAttachmentStore.getState();

  // Every draft the server never confirmed (typed while offline, or a save that failed mid-flight) is sent again once the link is back.
  conn.onLink({
    authenticated: () => {
      composer().resendPendingOnReconnect();
      newChat().resendPendingOnReconnect();
    },
  });

  conn.own('composer_draft.list', (event) => composer().applyDraftList(event.drafts));
  conn.own('composer_draft.updated', (event) =>
    composer().applyDraftUpdated(event.chatId, event.text, event.updatedAt),
  );
  conn.own('composer_draft.cleared', (event) =>
    composer().applyDraftCleared(event.chatId, event.updatedAt),
  );
  conn.own('composer_draft.attachments_list', (event) =>
    attachments().applyList(
      event.drafts.map((d) => ({ draftKey: d.chatId, attachments: d.attachments })),
      'chat',
    ),
  );
  conn.own('composer_draft.attachments_changed', (event) =>
    attachments().applyAttachmentsChanged(event.chatId, event.attachments),
  );

  conn.own('new_chat_draft.list', (event) => newChat().applyList(event.drafts));
  conn.own('new_chat_draft.updated', (event) =>
    newChat().applyUpdated(event.draft, event.updatedAt),
  );
  conn.own('new_chat_draft.removed', (event) => newChat().applyRemoved(event.id));
  conn.own('new_chat_draft.attachments_list', (event) =>
    attachments().applyList(
      event.drafts.map((d) => ({ draftKey: d.id, attachments: d.attachments })),
      'new-chat-draft',
    ),
  );
  conn.own('new_chat_draft.attachments_changed', (event) =>
    attachments().applyAttachmentsChanged(event.id, event.attachments),
  );
}
