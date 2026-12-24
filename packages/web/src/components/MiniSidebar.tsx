// MiniSidebar — the sidebar as a narrow rail of status dots (spec/14 § Mini
// sidebar). It takes over from the full sidebar when that is dragged narrower
// than its minimum, so the user can move up and down the chats while the rest
// of the screen is given to something else. A row is just its badge, named by
// its tooltip; the expand control at the top restores the full sidebar. While a
// batch runs the rail shows only the batch item (spec/14 § Batch mode).

import { useChatList } from '../lib/chatRows.js';
import { useMemo, type JSX } from 'react';
import { ChevronRight, Compass, Layers } from 'lucide-react';
import { type ChatRow, useBatchView, useExperimental, useListViewStore } from '@patch/client';
import { focusedChatId } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { groupChats, liftNeedsYou } from '../lib/chatGroups.js';
import { useOpenable } from '../lib/useOpenable.js';
import { ChatStatusBadge } from './ChatStatusBadge.js';

export function MiniSidebar(): JSX.Element {
  const chats = useChatList();
  const highlighted = useLayoutStore((s) => focusedChatId(s));
  const setSidebarMini = useUiStore((s) => s.setSidebarMini);
  const { running: batchRunning } = useBatchView();

  const experimental = useExperimental('experimentalManager');
  const chatSort = useListViewStore((s) => s.chatSort);
  const manualOrder = useUiStore((s) => s.manualOrder);
  const groupSort = useListViewStore((s) => s.groupSort);
  const grouped = useMemo(
    () => liftNeedsYou(groupChats(chats, { chatSort, groupSort, manualOrder })),
    [chats, chatSort, groupSort, manualOrder],
  );
  // Same order as the full sidebar: Manager, Needs you, pinned, then each project's rows,
  // with a hairline between projects.
  const groups: ChatRow[][] = batchRunning
    ? []
    : [
        ...(experimental && grouped.manager ? [[grouped.manager]] : []),
        ...(grouped.needsYou.length > 0 ? [grouped.needsYou] : []),
        ...(grouped.pinned.length > 0 ? [grouped.pinned] : []),
        ...grouped.folders.map((f) => f.rows),
      ];

  return (
    <aside className="sb-mini" data-testid="mini-sidebar">
      <button
        type="button"
        className="mini-expand"
        data-testid="mini-expand"
        aria-label="Expand sidebar"
        title="Expand sidebar"
        onClick={() => setSidebarMini(false)}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
      {batchRunning ? (
        <button
          type="button"
          className="mini-row mini-batch"
          data-testid="mini-batch"
          aria-label="Batch running"
          title="Batch running"
          onClick={() => setSidebarMini(false)}
        >
          <Layers size={16} aria-hidden />
        </button>
      ) : null}
      <div className="mini-list">
        {groups.map((rows, i) => (
          <div className="mini-group" key={i}>
            {rows.map((row) => (
              <MiniRow
                key={row.chatId}
                row={row}
                manager={row === grouped.manager}
                active={highlighted === row.chatId}
              />
            ))}
          </div>
        ))}
      </div>
    </aside>
  );
}

function MiniRow({
  row,
  manager,
  active,
}: {
  row: ChatRow;
  manager: boolean;
  active: boolean;
}): JSX.Element {
  const open = useOpenable({ kind: 'chat', chatId: row.chatId });
  return (
    <>
      <button
        type="button"
        className={`mini-row ${active ? 'active' : ''}`}
        data-testid={`mini-row-${row.chatId}`}
        title={row.name ?? 'New chat'}
        onClick={open.onClick}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        {manager ? <Compass size={16} aria-hidden /> : <ChatStatusBadge row={row} />}
      </button>
      {open.menu}
    </>
  );
}
