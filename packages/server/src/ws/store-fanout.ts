import type { SurfaceConnections } from '../areas/connections.js';
import type { ComposerDraftStore } from '../composer-drafts.js';
import type { DraftAttachmentStore } from '../draft-attachments.js';
import type { NewChatDraftStore } from '../new-chat-drafts.js';
import type { TaskStore } from '../tasks.js';
import type { ViewPositionStore } from '../view-position.js';

export interface StoreFanoutDeps {
  connections: Pick<SurfaceConnections, 'sendToAll'>;
  composerDrafts?: Pick<ComposerDraftStore, 'onChange'>;
  viewPosition?: Pick<ViewPositionStore, 'onChange'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'onChange'>;
  tasks?: Pick<TaskStore, 'onChange' | 'state'>;
  composerAttachments?: Pick<DraftAttachmentStore, 'onChange'>;
  newChatAttachments?: Pick<DraftAttachmentStore, 'onChange'>;
}

/**
 * Drafts and the view position are account-wide, not per host: every change,
 * from a surface's frame or a server-side clear, reaches every connected
 * surface including the sender, whose copy is already the same text.
 */
export function fanOutStoreChanges(deps: StoreFanoutDeps): () => void {
  const send = (event: Parameters<SurfaceConnections['sendToAll']>[0]): void => {
    deps.connections.sendToAll(event);
  };
  const { tasks } = deps;
  const unsubs = [
    deps.composerDrafts?.onChange((change) =>
      send(
        change.type === 'set'
          ? {
              type: 'composer_draft.updated',
              chatId: change.chatId,
              text: change.text,
              updatedAt: change.updatedAt,
            }
          : {
              type: 'composer_draft.cleared',
              chatId: change.chatId,
              updatedAt: change.updatedAt,
            },
      ),
    ),
    deps.viewPosition?.onChange((p) => send({ type: 'view_position.updated', ...p })),
    deps.newChatDrafts?.onChange((change) => {
      if (change.type === 'set') {
        const { updatedAt, ...draft } = change.draft;
        send({ type: 'new_chat_draft.updated', draft, updatedAt });
      } else {
        send({ type: 'new_chat_draft.removed', id: change.id, updatedAt: change.updatedAt });
      }
    }),
    tasks && tasks.onChange(() => send(tasks.state())),
    deps.composerAttachments?.onChange((c) =>
      send({
        type: 'composer_draft.attachments_changed',
        chatId: c.key,
        attachments: c.attachments,
        updatedAt: c.updatedAt,
      }),
    ),
    deps.newChatAttachments?.onChange((c) =>
      send({
        type: 'new_chat_draft.attachments_changed',
        id: c.key,
        attachments: c.attachments,
        updatedAt: c.updatedAt,
      }),
    ),
  ];
  return () => {
    for (const unsub of unsubs) unsub?.();
  };
}
