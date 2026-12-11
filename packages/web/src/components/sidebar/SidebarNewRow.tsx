import type { JSX } from 'react';
import { NewChatSplit } from '../NewChatSplit.js';

export function SidebarNewRow({ standalone }: { standalone: boolean }): JSX.Element {
  return (
    <div className="sb-new" data-testid="sb-new-row">
      <NewChatSplit standalone={standalone} />
    </div>
  );
}
