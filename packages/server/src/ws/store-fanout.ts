import type { Logger } from 'pino';
import type { ChatState } from '../chat-state.js';
import type { Roster } from '../roster.js';
import type { SurfaceConnections } from '../areas/connections.js';
import type { ComposerDraftStore } from '../composer-drafts.js';
import type { DraftAttachmentStore } from '../draft-attachments.js';
import type { NewChatDraftStore } from '../new-chat-drafts.js';
import type { ReadMarkStore } from '../read-marks.js';
import type { TaskStore } from '../tasks.js';
import type { ReportStore } from '../reports.js';
import type { ViewPositionStore } from '../view-position.js';
import type { ListViewStore } from '../list-view.js';

/** A change to more chats than this is told as one feed reset, not a `chat.state` each. */
export const READ_MARK_FANOUT_MAX = 200;

export interface StoreFanoutDeps {
  connections: Pick<SurfaceConnections, 'sendToAll'>;
  composerDrafts?: Pick<ComposerDraftStore, 'onChange'>;
  viewPosition?: Pick<ViewPositionStore, 'onChange'>;
  listView?: Pick<ListViewStore, 'onChange'>;
  readMarks?: Pick<ReadMarkStore, 'onChange'>;
  logger: Logger;
  chatState?: Pick<ChatState, 'open' | 'readMarkChanged' | 'stateEventFor' | 'settled'>;
  roster?: Pick<Roster, 'feedPosition'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'onChange'>;
  tasks?: Pick<TaskStore, 'onChange' | 'state'>;
  agentReports?: Pick<ReportStore, 'onChange' | 'state'>;
  composerAttachments?: Pick<DraftAttachmentStore, 'onChange'>;
  newChatAttachments?: Pick<DraftAttachmentStore, 'onChange'>;
}

/**
 * Drafts, the view position, the list view and the read marks are account-wide, not per host:
 * every change, from a surface's frame or a server-side clear, reaches every
 * connected surface including the sender, whose copy is already the same. A read
 * mark rides the chat's own `chat.state`, so a surface that was away catches up
 * from the account feed.
 */
export function fanOutStoreChanges(deps: StoreFanoutDeps): () => void {
  const send = (event: Parameters<SurfaceConnections['sendToAll']>[0]): void => {
    deps.connections.sendToAll(event);
  };
  const { tasks, agentReports } = deps;
  const unsubs = [
    deps.composerDrafts?.onChange((change) =>
      send(
        change.type === 'set'
          ? {
              type: 'composer_draft.updated',
              chatId: change.chatId,
              text: change.text,
              updatedAt: change.updatedAt,
              ...(change.by ? { from: change.by } : {}),
            }
          : {
              type: 'composer_draft.cleared',
              chatId: change.chatId,
              updatedAt: change.updatedAt,
              ...(change.by ? { from: change.by } : {}),
            },
      ),
    ),
    deps.viewPosition?.onChange((p) => send({ type: 'view_position.updated', ...p })),
    deps.listView?.onChange((v) => send({ type: 'list_view.updated', ...v })),
    deps.readMarks?.onChange(({ chatIds }) => {
      const { chatState, roster } = deps;
      if (!chatState || !roster) return;
      void (async () => {
        chatState.readMarkChanged(chatIds);
        if (chatIds.length > READ_MARK_FANOUT_MAX) {
          await chatState.settled();
          send({ type: 'feed.reset', feedPos: await roster.feedPosition() });
          return;
        }
        for (const chatId of chatIds) {
          await chatState.open(chatId);
          const state = chatState.stateEventFor(chatId);
          if (state) send(state);
        }
      })().catch((err: unknown) =>
        deps.logger.error({ err }, 'read mark: could not tell surfaces'),
      );
    }),
    deps.newChatDrafts?.onChange((change) => {
      if (change.type === 'set') {
        const { updatedAt, ...draft } = change.draft;
        send({
          type: 'new_chat_draft.updated',
          draft,
          updatedAt,
          ...(change.by ? { from: change.by } : {}),
        });
      } else {
        send({
          type: 'new_chat_draft.removed',
          id: change.id,
          updatedAt: change.updatedAt,
          ...(change.by ? { from: change.by } : {}),
        });
      }
    }),
    tasks && tasks.onChange(() => send(tasks.state())),
    agentReports && agentReports.onChange(() => send(agentReports.state())),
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
