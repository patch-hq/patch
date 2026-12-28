import { encode, type NewChatDraftBody, type TaskOp, type WireEvent } from '@patch/wire';
import type { DraftVerdict } from '../../draft-order.js';
import type { Logger } from 'pino';
import type { ConnectedSurface } from '../../areas/connections.js';
import type { ComposerDraftStore } from '../../composer-drafts.js';
import type { ChatState } from '../../chat-state.js';
import type { Roster } from '../../roster.js';
import { archiveChat } from '../../chat-lifecycle.js';
import type { HostLink } from '../../host-link.js';
import type { NewChatDraft, NewChatDraftStore } from '../../new-chat-drafts.js';
import { TaskOpError, type TaskStore } from '../../tasks.js';
import type { ViewPositionStore } from '../../view-position.js';
import type { ListViewStore } from '../../list-view.js';
import { sendControlError, type FrameTable } from './table.js';

export interface StoreFrameDeps {
  composerDrafts?: Pick<ComposerDraftStore, 'set' | 'clear'>;
  viewPosition?: Pick<ViewPositionStore, 'set'>;
  listView?: Pick<ListViewStore, 'set'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'set' | 'remove' | 'get'>;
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

/** A write that lost to a newer edit: its surface alone is told what the server holds in its place. */
function told(
  conn: ConnectedSurface,
  verdict: DraftVerdict | undefined,
  say: (lost: Extract<DraftVerdict, { applied: false }>) => WireEvent,
): 'stale' | undefined {
  if (verdict === undefined || verdict.applied) return undefined;
  // After the answer to the write (sent as soon as this handler returns), so the surface has finished with its write
  // when it hears what the server holds instead.
  const frame = encode(say(verdict));
  setImmediate(() => conn.socket.send(frame));
  return 'stale';
}

function newChatTold(
  conn: ConnectedSurface,
  store: Pick<NewChatDraftStore, 'get'> | undefined,
  id: string,
  verdict: DraftVerdict | undefined,
): 'stale' | undefined {
  return told(conn, verdict, (v) => {
    const held = store?.get(id);
    return held === undefined
      ? { type: 'new_chat_draft.removed', id, updatedAt: v.updatedAt, instead: true }
      : {
          type: 'new_chat_draft.updated',
          draft: toBody(held),
          updatedAt: v.updatedAt,
          instead: true,
        };
  });
}

function toBody(draft: NewChatDraft): NewChatDraftBody & { text: string } {
  const { updatedAt: _at, ...body } = draft;
  return body;
}

/**
 * Account-wide state the server owns (spec/14): a write here is not relayed to
 * any host, and each store's own `onChange` fans the result out to every surface.
 */
export function storeFrames(deps: StoreFrameDeps): FrameTable {
  return {
    'composer_draft.set': (event, conn) => {
      const edit = { at: event.at, sentAt: event.sentAt };
      const verdict = deps.composerDrafts?.set(event.chatId, event.text, conn.surfaceId, edit);
      return told(conn, verdict, (v) =>
        v.text === null
          ? {
              type: 'composer_draft.cleared',
              chatId: event.chatId,
              updatedAt: v.updatedAt,
              instead: true,
            }
          : {
              type: 'composer_draft.updated',
              chatId: event.chatId,
              text: v.text,
              updatedAt: v.updatedAt,
              instead: true,
            },
      );
    },
    'composer_draft.clear': (event, conn) => {
      const edit = { at: event.at, sentAt: event.sentAt };
      const verdict = deps.composerDrafts?.clear(event.chatId, conn.surfaceId, edit);
      return told(conn, verdict, (v) =>
        v.text === null
          ? {
              type: 'composer_draft.cleared',
              chatId: event.chatId,
              updatedAt: v.updatedAt,
              instead: true,
            }
          : {
              type: 'composer_draft.updated',
              chatId: event.chatId,
              text: v.text,
              updatedAt: v.updatedAt,
              instead: true,
            },
      );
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
      const edit = { at: event.at, sentAt: event.sentAt };
      return newChatTold(
        conn,
        deps.newChatDrafts,
        event.draft.id,
        deps.newChatDrafts?.set(event.draft, conn.surfaceId, edit),
      );
    },
    'new_chat_draft.remove': (event, conn) => {
      const edit = { at: event.at, sentAt: event.sentAt };
      return newChatTold(
        conn,
        deps.newChatDrafts,
        event.id,
        deps.newChatDrafts?.remove(event.id, conn.surfaceId, edit),
      );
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
