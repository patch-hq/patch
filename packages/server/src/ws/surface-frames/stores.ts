import type { TaskOp } from '@patch/wire';
import type { Logger } from 'pino';
import type { ConnectedSurface } from '../../areas/connections.js';
import type { ComposerDraftStore } from '../../composer-drafts.js';
import type { ChatState } from '../../chat-state.js';
import type { Roster } from '../../roster.js';
import { archiveChat } from '../../chat-lifecycle.js';
import type { HostLink } from '../../host-link.js';
import type { NewChatDraftStore } from '../../new-chat-drafts.js';
import { TaskOpError, type TaskStore } from '../../tasks.js';
import type { ViewPositionStore } from '../../view-position.js';
import type { ListViewStore } from '../../list-view.js';
import { sendControlError, type FrameTable } from './table.js';

export interface StoreFrameDeps {
  composerDrafts?: Pick<ComposerDraftStore, 'set' | 'clear'>;
  viewPosition?: Pick<ViewPositionStore, 'set'>;
  listView?: Pick<ListViewStore, 'set'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'set' | 'remove'>;
  tasks?: Pick<TaskStore, 'apply'>;
  hostLink: Pick<HostLink, 'send'>;
  chatState: Pick<ChatState, 'open'>;
  roster: Pick<Roster, 'get'>;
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
    'composer_draft.set': (event, conn) => {
      deps.composerDrafts?.set(event.chatId, event.text, conn.surfaceId);
    },
    'composer_draft.clear': (event, conn) => {
      deps.composerDrafts?.clear(event.chatId, conn.surfaceId);
    },
    'view_position.set': (event, conn, log: Logger) => {
      const { type: _t, ...pos } = event;
      const changed = deps.viewPosition?.set(conn.surfaceId, pos, conn.surfaceKind);
      log.info(
        { surfaceId: conn.surfaceId, page: pos.page, id: pos.id, seq: pos.seq, changed },
        changed ? 'view-position: set' : 'view-position: ignored, unchanged',
      );
    },
    'list_view.set': (event) => {
      const { type: _t, ...patch } = event;
      deps.listView?.set(patch);
    },
    'new_chat_draft.set': (event, conn) => {
      deps.newChatDrafts?.set(event.draft, conn.surfaceId);
    },
    'new_chat_draft.remove': (event, conn) => {
      deps.newChatDrafts?.remove(event.id, conn.surfaceId);
    },
    'tasks.place': (event, conn) => {
      applyTaskOp(deps.tasks, conn, event.op);
    },
    'tasks.op': async (event, conn, log: Logger) => {
      const applied = applyTaskOp(deps.tasks, conn, event.op);
      // Ticking a task off archives its ACTIVE chats exactly as archiving each by hand
      // (spec/04 § Tasks): a deleted, already archived or unknown chat is left alone,
      // and a running one is stopped first.
      for (const chatId of applied?.archive ?? []) {
        if ((await deps.chatState.open(chatId))?.status !== 'active') continue;
        const refusal = await archiveChat(deps, conn.surfaceId, chatId, true);
        if (refusal)
          log.warn(
            { chatId, reason: refusal.reason },
            'tasks: a chat in a ticked-off task was not archived',
          );
      }
    },
  };
}
