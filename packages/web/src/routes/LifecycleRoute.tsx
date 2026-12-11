// /lifecycle/:kind — Hidden, Archived, Snoozed, Deleted or Automations as a
// view of the chat query (spec/14 § Lifecycle views): search, filters and sort
// in the toolbar, the server's pages under group headings, bulk actions where
// the section has them. What each view offers is the table in `@patch/wire`.
import { useEffect, useRef, useState, type JSX } from 'react';
import {
  SECTION_VIEWS,
  isViewKind,
  sortOfView,
  viewQuery,
  type ChatQuery,
  type ViewKind,
} from '@patch/wire';
import { BulkBar } from '../components/chat-query/BulkBar.js';
import { QueryList } from '../components/chat-query/QueryList.js';
import { QueryToolbar } from '../components/chat-query/QueryToolbar.js';
import { NO_SELECTION, toggle, type Selection } from '../lib/chatQuerySelection.js';
import { isNearScrollBottom } from '../lib/scrollPaging.js';
import { useChatQuery } from '../lib/useChatQuery.js';

export function LifecycleRoute({ section }: { section: string }): JSX.Element {
  if (!isViewKind(section)) {
    return (
      <div className="route-error" data-testid="lifecycle-route-error">
        Unknown section: {section}
      </div>
    );
  }
  return <LifecycleView key={section} kind={section} />;
}

function LifecycleView({ kind }: { kind: ViewKind }): JSX.Element {
  const view = SECTION_VIEWS[kind];
  const [chosen, setChosen] = useState<ChatQuery>({ section: view.section });
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const state = useChatQuery(viewQuery(kind, chosen));
  const host = useRef<HTMLElement | null>(null);

  // What was selected was selected under another query.
  useEffect(() => setSelection(NO_SELECTION), [state.query]);
  // A page that does not reach the bottom of the window would never be scrolled for the next.
  useEffect(() => {
    if (host.current && isNearScrollBottom(host.current) && state.hasMore) state.loadMore();
  }, [state]);

  return (
    <main
      className="lifecycle-route"
      data-testid="lifecycle-route"
      data-scroll-host
      ref={host}
      onScroll={(e) => {
        if (isNearScrollBottom(e.currentTarget) && state.hasMore) state.loadMore();
      }}
    >
      <header className="route-head">
        <div className="route-head-title">
          <h1 className="display">{view.title}</h1>
        </div>
      </header>
      <div className="lifecycle-route-body" data-testid={`lifecycle-route-${kind}`}>
        <QueryToolbar kind={kind} query={chosen} total={state.total} onChange={setChosen} />
        {view.bulk.length > 0 ? (
          <BulkBar
            query={state.query}
            actions={view.bulk}
            total={state.total}
            selection={selection}
            onChange={setSelection}
          />
        ) : null}
        {state.error !== null ? (
          <div className="empty-hint" data-testid="lifecycle-load-error">
            Failed to load {view.title.toLowerCase()} chats: {state.error}
          </div>
        ) : null}
        {state.total === 0 && !state.loading ? (
          <div className="empty-hint" data-testid="lifecycle-route-empty">
            No {view.title.toLowerCase()} chats
          </div>
        ) : (
          <QueryList
            kind={kind}
            rows={state.rows}
            by={sortOfView(kind, state.query).by}
            selection={selection}
            selectable={view.bulk.length > 0}
            onToggle={(id) => setSelection((s) => toggle(s, id))}
          />
        )}
      </div>
    </main>
  );
}
