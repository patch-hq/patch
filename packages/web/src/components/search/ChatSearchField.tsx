import type { JSX } from 'react';
import { Search } from 'lucide-react';
import { CloseIcon } from '../icons.js';
import { useUiStore } from '../../stores/uiStore.js';

/**
 * The sidebar's search field, shown while `uiStore.searchOpen`. It takes focus
 * on mount; × or Escape closes it and clears the query. The query lives in
 * `uiStore.searchQuery`, so it stays put when a result is opened. Carries
 * `data-search-input`, so ⌘K re-focuses it (lib/searchTarget.ts); and
 * `data-search-global`, so ⌘F does not — over a transcript that chord is the
 * browser's find bar (spec/14 § Reserved OS chords).
 */
export function ChatSearchField({
  placeholder = 'Search chats',
}: {
  placeholder?: string;
}): JSX.Element {
  const query = useUiStore((s) => s.searchQuery);
  const setQuery = useUiStore((s) => s.setSearchQuery);
  const close = useUiStore((s) => s.closeSearch);
  return (
    <div className="chat-search-wrap">
      <Search size={15} aria-hidden className="chat-search-icon" />
      <input
        type="search"
        className="chat-search"
        data-testid="chat-search"
        data-search-input
        data-search-global
        autoFocus
        placeholder={placeholder}
        aria-label={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          close();
        }}
      />
      <button
        type="button"
        className="icon-btn chat-search-clear"
        data-testid="chat-search-clear"
        aria-label="Close search"
        onClick={close}
      >
        <CloseIcon size={15} />
      </button>
    </div>
  );
}
