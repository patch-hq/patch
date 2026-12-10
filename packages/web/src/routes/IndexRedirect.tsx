// `/` redirects to the chat the user was last on (the focused group's chat in
// the persisted layout) while the sidebar still offers it — not archived,
// deleted, hidden or snoozed — else to the Manager chat if one exists,
// otherwise renders a no-chat empty state.

import type { JSX } from 'react';
import { Navigate } from 'react-router-dom';
import { SPECIAL_THREAD_IDS, inSnoozedSection } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { isHidden } from '../stores/types.js';

export function IndexRedirect(): JSX.Element {
  const chats = useChatStore((s) => s.chats);
  // Look the Manager thread up by its canonical id — the store is keyed by
  // chatId. The old name/folder heuristic never matched the real chat (name is
  // lowercase "manager", folder is the full thread path), so `/` wrongly fell
  // through to the empty state even when Manager existed.
  const lastId = useLayoutStore(
    (s) => s.groups.find((g) => g.id === s.focusedGroupId)?.chatId ?? null,
  );
  const last = lastId === null ? undefined : chats[lastId];
  if (
    last &&
    last.status !== 'archived' &&
    last.status !== 'deleted' &&
    !isHidden(last) &&
    !inSnoozedSection(last)
  ) {
    return <Navigate to={`/chats/${last.chatId}`} replace />;
  }
  const manager = chats[SPECIAL_THREAD_IDS.manager];
  if (manager) return <Navigate to={`/chats/${manager.chatId}`} replace />;
  return (
    <main className="empty-state" data-testid="no-chat">
      <h1 className="display">No chat open</h1>
    </main>
  );
}
