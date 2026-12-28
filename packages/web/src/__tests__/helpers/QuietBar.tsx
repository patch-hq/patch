import type { JSX } from 'react';
import type { ChatRow } from '@patch/client';
import type { ChatStatusView } from '@patch/wire';
import { ChatBar } from '../../components/ChatBar.js';

/** The chat bar for a chat with nothing running, no artifacts and no agents. */
export const QuietBar = ({
  row,
  goal = null,
}: {
  row: ChatRow;
  goal?: ChatStatusView['goal'];
}): JSX.Element => (
  <ChatBar
    row={row}
    status={{ goal, background: [], items: [], agents: [], about: [] }}
    onArchiveItem={() => {}}
    onReview={() => {}}
  />
);
