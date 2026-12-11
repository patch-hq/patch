import { act } from '@testing-library/react';
import { openPath, openRef } from '../../lib/open.js';

/** Put a chat (or, with null, a page that has none) in the focused tab, as the layout would have it. */
export function focusChat(chatId: string | null): void {
  act(() => (chatId === null ? openPath('/jobs') : openRef({ kind: 'chat', chatId })));
}
