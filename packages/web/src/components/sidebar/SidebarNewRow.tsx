import type { JSX } from 'react';
import { Search } from 'lucide-react';
import { shortcutLabel, useActionGlyphs } from '../../lib/shortcuts.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatSearchField } from '../ChatSearch.js';
import { NewChatSplit } from '../NewChatSplit.js';

/** New chat and the search button, which the search field takes over while it is open. */
export function SidebarNewRow({
  standalone,
  searchable = true,
}: {
  standalone: boolean;
  searchable?: boolean;
}): JSX.Element {
  const searchOpen = useUiStore((s) => s.searchOpen);
  const openSearch = useUiStore((s) => s.openSearch);
  const searchGlyphs = useActionGlyphs('search');
  return (
    <div className="sb-new" data-testid="sb-new-row">
      {searchOpen && searchable ? (
        <ChatSearchField />
      ) : (
        <>
          <NewChatSplit standalone={standalone} />
          {searchable ? (
            <button
              type="button"
              className="sb-search-btn"
              data-testid="sb-search-open"
              aria-label="Search chats"
              title={`Search chats (${shortcutLabel(searchGlyphs)})`}
              onClick={openSearch}
            >
              <Search size={17} aria-hidden />
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
