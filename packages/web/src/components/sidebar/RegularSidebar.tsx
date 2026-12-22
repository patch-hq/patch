import { useRef, type JSX } from 'react';
import { GettingStartedCard } from '../GettingStarted.js';
import { ChatSearchResults } from '../search/ChatSearchResults.js';
import { SidebarLifecycleIcons } from '../SidebarLifecycleIcons.js';
import { SelectionBar } from '../SidebarSelection.js';
import { SidebarNav } from '../SidebarNav.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatList } from './ChatList.js';
import { ManagerRow } from './ManagerRow.js';
import { SidebarListHeader } from './SidebarListHeader.js';
import { SidebarNewRow } from './SidebarNewRow.js';
import { useHasChats, useSidebarView } from './useSidebarView.js';
import { useDragAutoScroll } from './useDragAutoScroll.js';
import { searchableQuery, useListViewStore } from '@patch/client';

/**
 * The regular (non-batch) sidebar body: a fixed top band, the one scrolling
 * band (the chat list or search results), the cold-storage icons and the nav.
 * Only the middle band scrolls, so the rest stays in reach however many chats
 * there are (spec/14 § Sidebar → Scroll regions). While searching, the body is
 * only the filter chips and the results.
 */
export function RegularSidebar({ standalone }: { standalone: boolean }): JSX.Element {
  const activeSearch = searchableQuery(useUiStore((s) => s.searchQuery));
  const attentionOnly = useListViewStore((s) => s.filter === 'unread');
  const hasChats = useHasChats();
  const model = useSidebarView(activeSearch !== null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollEdge = useDragAutoScroll(scrollRef);
  if (activeSearch !== null) return <ChatSearchResults query={activeSearch} />;
  return (
    <>
      <SidebarNewRow standalone={standalone} />
      <ManagerRow />
      <GettingStartedCard />
      {hasChats ? <SidebarListHeader /> : null}
      <SelectionBar />
      <div
        ref={scrollRef}
        className="sb-scroll"
        data-testid="sb-scroll"
        data-scroll-host
        onMouseEnter={model.holdOrder}
        onMouseLeave={model.releaseOrder}
      >
        <ChatList model={model} />
      </div>
      {autoScrollEdge}
      {attentionOnly ? null : <SidebarLifecycleIcons />}
      <SidebarNav />
    </>
  );
}
