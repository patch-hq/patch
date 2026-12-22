// The chat panel when `/chats/:chatId` names a chat this surface has no row for (spec/14 § Main
// chat panel — Unknown chat). `useChatLookup` decides whether it is still loading, gone, or failed.

import type { JSX } from 'react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { useChatLookup } from '@patch/client';
import { OpenableLink } from './OpenableLink.js';

export function ChatNotFound({ chatId }: { chatId: string }): JSX.Element {
  const lookup = useChatLookup(chatId);

  if (lookup.phase === 'looking' || lookup.phase === 'found') {
    return (
      <main className="chat-main" data-testid="chat-main-loading">
        <div className="chat-missing">
          <p className="chat-missing-note">Loading chat…</p>
        </div>
      </main>
    );
  }

  return (
    <main className="chat-main" data-testid="chat-main-empty">
      <div className="chat-missing">
        <h2 className="chat-missing-title">
          {lookup.phase === 'absent' ? 'Chat not found' : 'Could not load this chat'}
        </h2>
        <p className="chat-missing-note" data-testid="chat-missing-detail">
          {lookup.phase === 'absent' ? chatId : lookup.message}
        </p>
        <div className="chat-missing-actions">
          <OpenableLink
            opens={{ kind: 'chat', chatId: SPECIAL_THREAD_IDS.manager }}
            className="btn btn-lg btn-primary"
            data-testid="chat-missing-manager"
          >
            Back to Manager
          </OpenableLink>
          <button
            type="button"
            className="btn btn-lg"
            data-testid="chat-missing-retry"
            onClick={lookup.retry}
          >
            Retry
          </button>
        </div>
      </div>
    </main>
  );
}
