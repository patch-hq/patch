import type { JSX } from 'react';
import { searchNote, useLinkDown, useRetryView } from '@patch/client';
import { focusedChatId } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { LoadState } from '../LoadState.js';
import { SearchFilterChips } from './SearchFilterChips.js';
import { SearchHitRow } from './SearchHitRow.js';
import { useChatSearch } from './useChatSearch.js';

/**
 * The sidebar while searching: the group chips, the order, then one list
 * of every match. `query` is already trimmed and long enough to send — the caller
 * decides when search is on.
 */
export function ChatSearchResults({ query }: { query: string }): JSX.Element {
  const exclude = useUiStore((s) => s.searchExclude);
  const toggle = useUiStore((s) => s.toggleSearchExclude);
  const sort = useUiStore((s) => s.searchSort);
  const setSort = useUiStore((s) => s.setSearchSort);
  const { response, loading, error, retry: ask } = useChatSearch(query, exclude, sort);
  const { view, retry } = useRetryView(
    { hasValue: response !== null, pending: loading, error },
    ask,
  );
  const focused = useLayoutStore(focusedChatId);
  const held = searchNote(error, useLinkDown(), loading);
  return (
    <>
      <SearchFilterChips
        counts={response?.counts ?? null}
        exclude={exclude}
        onToggle={toggle}
        sort={sort}
        onSort={setSort}
      />
      {response !== null && response.indexing !== null ? (
        <div className="sr-note" data-testid="chat-search-indexing">
          Still indexing: some messages not searched yet
        </div>
      ) : null}
      <div
        className={`sb-scroll sr-list${loading ? ' is-loading' : ''}`}
        data-testid="chat-search-results"
      >
        {held !== null && (held.failed || response === null) ? (
          <div
            className="empty-hint"
            data-testid={held.failed ? 'chat-search-error' : 'chat-search-waiting'}
          >
            {held.text}
            {held.failed ? (
              <button type="button" className="btn" onClick={retry}>
                Retry
              </button>
            ) : null}
          </div>
        ) : response === null ? (
          view === 'slow' ? (
            <LoadState view={view} failed={{ text: '' }} onRetry={retry} />
          ) : null
        ) : response.hits.length === 0 && !loading ? (
          <div className="empty-hint" data-testid="chat-search-empty">
            No chats match “{query}”.
          </div>
        ) : (
          response.hits.map((hit) => (
            <SearchHitRow key={hit.chatId} hit={hit} active={hit.chatId === focused} />
          ))
        )}
      </div>
    </>
  );
}
