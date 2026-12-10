import type { TaskOp } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface } from '../../areas/connections.js';
import type { ComposerDraftStore } from '../../composer-drafts.js';
import type { HostLink } from '../../host-link.js';
import type { NewChatDraftStore } from '../../new-chat-drafts.js';
import { TaskOpError, type TaskStore } from '../../tasks.js';
import type { ViewPositionStore } from '../../view-position.js';
import { sendControlError, type FrameTable } from './table.js';

export interface StoreFrameDeps {
  composerDrafts?: Pick<ComposerDraftStore, 'set' | 'clear'>;
  viewPosition?: Pick<ViewPositionStore, 'set'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'set' | 'remove'>;
  tasks?: Pick<TaskStore, 'apply'>;
  hostLink: Pick<HostLink, 'send'>;
}

/** Apply a task change for a surface; a change the store refuses is told to that surface and yields null. */
export function applyTaskOp(
  tasks: Pick<TaskStore, 'apply'> | undefined,
  conn: ConnectedSurface,
  op: TaskOp,
): { archive: string[] } | null {
  if (!tasks) {
    sendControlError(conn, 'invalid_frame', 'tasks are not available on this server');
    return null;
  }
  try {
    return tasks.apply(op);
  } catch (err) {
    if (!(err instanceof TaskOpError)) throw err;
    sendControlError(conn, 'invalid_frame', err.message);
    return null;
  }
}

/**
 * Account-wide state the server owns (spec/14): a write here is not relayed to
 * any host, and each store's own `onChange` fans the result out to every surface.
 */
export function storeFrames(deps: StoreFrameDeps): FrameTable {
  return {
    'composer_draft.set': (event) => {
      deps.composerDrafts?.set(event.chatId, event.text);
    },
    'composer_draft.clear': (event) => {
      deps.composerDrafts?.clear(event.chatId);
    },
    'view_position.set': (event, conn, log: Logger) => {
      const { type: _t, ...pos } = event;
      const changed = deps.viewPosition?.set(conn.surfaceId, pos, conn.surfaceKind);
      log.info(
        { surfaceId: conn.surfaceId, page: pos.page, id: pos.id, seq: pos.seq, changed },
        changed ? 'view-position: set' : 'view-position: ignored, unchanged',
      );
    },
    'new_chat_draft.set': (event) => {
      deps.newChatDrafts?.set(event.draft);
    },
    'new_chat_draft.remove': (event) => {
      deps.newChatDrafts?.remove(event.id);
    },
    'tasks.op': (event, conn) => {
      const applied = applyTaskOp(deps.tasks, conn, event.op);
      // Ticking a task off archives its chats exactly as archiving each by hand, routed to each chat's own host.
      for (const chatId of applied?.archive ?? []) {
        deps.hostLink.send(conn.surfaceId, {
          type: 'chat.archive_request',
          chatId,
          archived: true,
        });
      }
    },
  };
}
