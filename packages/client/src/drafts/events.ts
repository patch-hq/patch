// Owns the server-held drafts: the composer's per chat and the new-chat ones, with their attachments.

import type { Connection } from '../connection/connection.js';
import { outbox } from '../delivery/outbox.js';
import { draftsPlatform } from '../platform.js';
import { useComposerDraftStore } from './composerDraftStore.js';
import { useNewChatDraftStore } from './newChatDraftStore.js';

export function registerDraftEvents(conn: Connection): void {
  const composer = () => useComposerDraftStore.getState();
  const newChat = () => useNewChatDraftStore.getState();
  const attachments = () => draftsPlatform().attachments.getState();

  // What the outbox holds is what this surface still owes: until it has been reloaded after a restart, a draft
  // the server tells of would be judged against an empty outbox and overwrite text typed offline.
  const afterReload = (apply: () => void): void => {
    if (outbox.isResumed()) apply();
    else void outbox.resumed().then(apply);
  };

  conn.own('composer_draft.list', (e) => afterReload(() => composer().applyDraftList(e.drafts)));
  conn.own('composer_draft.updated', (e) =>
    afterReload(() =>
      composer().applyDraftUpdated(e.chatId, e.text, e.updatedAt, e.from, e.instead === true),
    ),
  );
  conn.own('composer_draft.cleared', (e) =>
    afterReload(() =>
      composer().applyDraftCleared(e.chatId, e.updatedAt, e.from, e.instead === true),
    ),
  );
  conn.own('composer_draft.attachments_list', (e) =>
    attachments().applyList(
      e.drafts.map((d) => ({ draftKey: d.chatId, attachments: d.attachments })),
      'chat',
    ),
  );
  conn.own('composer_draft.attachments_changed', (e) =>
    attachments().applyAttachmentsChanged(e.chatId, e.attachments),
  );

  conn.own('new_chat_draft.list', (e) => afterReload(() => newChat().applyList(e.drafts)));
  conn.own('new_chat_draft.updated', (e) =>
    afterReload(() => newChat().applyUpdated(e.draft, e.updatedAt, e.from, e.instead === true)),
  );
  conn.own('new_chat_draft.removed', (e) =>
    afterReload(() => newChat().applyRemoved(e.id, e.updatedAt, e.from, e.instead === true)),
  );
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
