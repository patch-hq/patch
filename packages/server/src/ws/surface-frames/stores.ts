import type { Logger } from 'pino';
import type { ComposerDraftStore } from '../../composer-drafts.js';
import type { NewChatDraftStore } from '../../new-chat-drafts.js';
import type { ViewPositionStore } from '../../view-position.js';
import type { FrameTable } from './table.js';

export interface StoreFrameDeps {
  composerDrafts?: Pick<ComposerDraftStore, 'set' | 'clear'>;
  viewPosition?: Pick<ViewPositionStore, 'set'>;
  newChatDrafts?: Pick<NewChatDraftStore, 'set' | 'remove'>;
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
  };
}
