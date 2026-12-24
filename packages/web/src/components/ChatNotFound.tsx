// The chat panel when `/chats/:chatId` names a chat this surface has no row for (spec/14 § Main
// chat panel — Unknown chat). `useChatLookup` decides whether it is loading, slow, waiting for the
// link, gone, or failed; every one of them leaves the way back.

import type { JSX } from 'react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { LOAD_WAITING_WORDS, useChatLookup } from '@patch/client';
import { OpenableLink } from './OpenableLink.js';

export function ChatNotFound({ chatId }: { chatId: string }): JSX.Element {
  const lookup = useChatLookup(chatId);
  // `found` is the moment before the roster shows the row: still loading.
  const view =
    lookup.phase === 'looking' ? lookup.view : lookup.phase === 'found' ? 'loading' : null;
  const loading = view === 'loading';
  const retry =
    lookup.phase === 'found'
      ? null
      : lookup.phase === 'looking' && view !== 'slow'
        ? null
        : lookup.retry;

  return (
    <main className="chat-main" data-testid={loading ? 'chat-main-loading' : 'chat-main-empty'}>
      <div className="chat-missing">
        {view === null ? (
          <>
            <h2 className="chat-missing-title">
              {lookup.phase === 'absent' ? 'Chat not found' : 'Could not load this chat'}
            </h2>
            <p className="chat-missing-note" data-testid="chat-missing-detail">
              {lookup.phase === 'absent' ? chatId : lookup.phase === 'failed' ? lookup.message : ''}
            </p>
          </>
        ) : (
          <p className="chat-missing-note" data-testid={`load-${view}`}>
            {loading ? 'Loading chat…' : view === 'waiting' ? LOAD_WAITING_WORDS : 'Still loading'}
          </p>
        )}
        <div className="chat-missing-actions">
          <OpenableLink
            opens={{ kind: 'chat', chatId: SPECIAL_THREAD_IDS.manager }}
            className="btn btn-lg btn-primary"
            data-testid="chat-missing-manager"
          >
            Back to Manager
          </OpenableLink>
          {retry ? (
            <button
              type="button"
              className="btn btn-lg"
              data-testid="chat-missing-retry"
              onClick={retry}
            >
              Retry
            </button>
          ) : null}
        </div>
      </div>
    </main>
  );
}
