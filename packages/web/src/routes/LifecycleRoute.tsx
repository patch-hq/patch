// /lifecycle/:kind — Hidden, Archived, Snoozed or Deleted as a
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
import { NO_SELECTION, toggle, useRetryView, type Selection } from '@patch/client';
import { LoadState } from '../components/LoadState.js';
import { isNearScrollBottom } from '../lib/scrollPaging.js';
import { useChatQuery } from '../lib/useChatQuery.js';

/** `folder` and `host` together name the project the view starts filtered to. */
export function LifecycleRoute({
  section,
  folder,
  host,
}: {
  section: string;
  folder?: string;
  host?: string;
}): JSX.Element {
  if (!isViewKind(section)) {
    return (
      <div className="route-error" data-testid="lifecycle-route-error">
        Unknown section: {section}
      </div>
    );
  }
  const project = folder !== undefined && host !== undefined ? { folder, host } : null;
  return <LifecycleView key={`${section}\0${folder}\0${host}`} kind={section} project={project} />;
}

function LifecycleView({
  kind,
  project,
}: {
  kind: ViewKind;
  project: { folder: string; host: string } | null;
}): JSX.Element {
  const view = SECTION_VIEWS[kind];
  const [chosen, setChosen] = useState<ChatQuery>({
    section: view.section,
    ...(project && { filters: { folders: [project.folder], hostIds: [project.host] } }),
  });
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const state = useChatQuery(viewQuery(kind, chosen));
  const host = useRef<HTMLElement | null>(null);
  const { view: load, retry } = useRetryView(
    { hasValue: state.total !== null, pending: state.loading, error: state.error },
    state.retry,
  );

  // What was selected was selected under another query.
  useEffect(() => setSelection(NO_SELECTION), [state.query]);
  // A page that does not reach the bottom of the window would never be scrolled for the next.
  useEffect(() => {
    // A page that was refused waits for Retry rather than being asked for again at once.
    if (
      host.current &&
      isNearScrollBottom(host.current) &&
      state.hasMore &&
      state.moreError === null
    )
      state.loadMore();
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
        {load !== 'shown' ? (
          <LoadState
            view={load}
            failed={{
              text: `Failed to load ${view.title.toLowerCase()} chats: ${state.error ?? ''}`,
            }}
            onRetry={retry}
          />
        ) : state.total === 0 ? (
          <div className="empty-hint" data-testid="lifecycle-route-empty">
            No {view.title.toLowerCase()} chats
          </div>
        ) : (
          <>
            <QueryList
              kind={kind}
              rows={state.rows}
              by={sortOfView(kind, state.query).by}
              selection={selection}
              selectable={view.bulk.length > 0}
              onToggle={(id) => setSelection((s) => toggle(s, id))}
            />
            {state.moreError !== null ? (
              <LoadState
                view="failed"
                failed={{ text: `Couldn’t load more chats: ${state.moreError}` }}
                onRetry={state.retry}
              />
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
