import type { JSX } from 'react';
import type { ChatRow } from '@patch/client';
import { ChatBar } from '../../components/ChatBar.js';

/** The chat bar for a chat with nothing running, no artifacts and no agents. */
export const QuietBar = ({ row }: { row: ChatRow }): JSX.Element => (
  <ChatBar
    row={row}
    status={{ goal: null, background: [], items: [], agents: [], about: [] }}
    onArchiveItem={() => {}}
  />
);
