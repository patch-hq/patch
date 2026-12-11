import type { JSX } from 'react';
import { GettingStartedCard } from '../GettingStarted.js';
import { ChatSearchResults, SearchMatchLine } from '../ChatSearch.js';
import { ChatRowView } from '../SidebarChatRow.js';
import { SidebarLifecycleIcons } from '../SidebarLifecycleIcons.js';
import { SelectionBar } from '../SidebarSelection.js';
import { SidebarNav } from '../SidebarNav.js';
import { searchableQuery, searchHitSeq } from '../../lib/chatSearch.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatList } from './ChatList.js';
import { ManagerRow } from './ManagerRow.js';
import { SidebarListHeader } from './SidebarListHeader.js';
import { SidebarNewRow } from './SidebarNewRow.js';
import { useHasChats, useSidebarView } from './useSidebarView.js';

/**
 * The regular (non-batch) sidebar body: a fixed top band, the one scrolling
 * band (the chat list or search results), the cold-storage icons and the nav.
 * Only the middle band scrolls, so the rest stays in reach however many chats
 * there are (spec/14 § Sidebar → Scroll regions).
 */
export function RegularSidebar({ standalone }: { standalone: boolean }): JSX.Element {
  const activeSearch = searchableQuery(useUiStore((s) => s.searchQuery));
  const attentionOnly = useUiStore((s) => s.attentionOnly);
  const hasChats = useHasChats();
  const model = useSidebarView(activeSearch !== null);
  return (
    <>
      <SidebarNewRow standalone={standalone} />
      <ManagerRow />
      <GettingStartedCard />
      {hasChats ? <SidebarListHeader /> : null}
      <SelectionBar />
      <div
        className="sb-scroll"
        data-testid="sb-scroll"
        data-scroll-host
        onMouseEnter={model.holdOrder}
        onMouseLeave={model.releaseOrder}
      >
        {activeSearch !== null ? (
          <ChatSearchResults
            query={activeSearch}
            renderRow={(row, hit) => (
              <ChatRowView
                key={row.chatId}
                row={row}
                archived={row.status === 'archived'}
                seq={searchHitSeq(hit)}
                matchLine={<SearchMatchLine hit={hit} />}
              />
            )}
          />
        ) : (
          <ChatList model={model} />
        )}
      </div>
      {attentionOnly ? null : <SidebarLifecycleIcons />}
      <SidebarNav />
    </>
  );
}
