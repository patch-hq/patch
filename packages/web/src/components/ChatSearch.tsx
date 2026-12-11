// Global chat search in the sidebar (spec/03 § Chat search, spec/14 § Sidebar).
//
// One field in the sidebar's fixed top band searches every chat on every host —
// names and everything that was said — through `GET /api/chats/search`. While
// the trimmed query is long enough to send, the scrolling band shows the results
// in place of the chat list. The request is debounced, and only the latest
// query's answer may render: an earlier one landing late is dropped. Until the
// server answers, the chats this surface already holds are filtered locally so
// the band is never blank; the server's answer then replaces that wholesale.
// A host that could not be searched is always named under the results.

import type { JSX } from 'react';
import { Search } from 'lucide-react';
import { CloseIcon } from './icons.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useOpenable } from '../lib/useOpenable.js';
import { hrefOf } from '../layout/url.js';
import { visibleChatIds } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import type { ChatSearchHit, ChatSearchHostResult } from '@patch/wire';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/chatStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import {
  highlightSegments,
  hostMarkerText,
  localSearchHits,
  searchHitSeq,
  sectionLabel,
} from '../lib/chatSearch.js';
import { relativeTime } from '../lib/relativeTime.js';

/** How long typing has to pause before the query is sent. */
export const SEARCH_DEBOUNCE_MS = 250;
/** Results per page. */
const PAGE = 20;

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
        className="chat-search-clear"
        data-testid="chat-search-clear"
        aria-label="Close search"
        onClick={close}
      >
        <CloseIcon size={15} />
      </button>
    </div>
  );
}

interface Loaded {
  query: string;
  fullText: boolean;
  includeArchived: boolean;
  includeHidden: boolean;
  hits: ChatSearchHit[];
  hosts: ChatSearchHostResult[];
  nextOffset: number | null;
}

interface Failure {
  query: string;
  message: string;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Append a page, dropping any chat already listed (a chat whose rank moved). */
function appendHits(prev: ChatSearchHit[], next: ChatSearchHit[]): ChatSearchHit[] {
  const seen = new Set(prev.map((h) => h.chatId));
  return [...prev, ...next.filter((h) => !seen.has(h.chatId))];
}

/**
 * The results band. `query` is already trimmed and at least
 * `CHAT_SEARCH_MIN_QUERY` long — the caller decides when search is on.
 */
export function ChatSearchResults({
  query,
  section,
  renderRow,
}: {
  query: string;
  /**
   * Draws a hit as the list's own chat row (same buttons and menu) when the
   * chat is one this surface holds. A hit it holds no row for is drawn as a
   * plain result row.
   */
  renderRow?: (row: ChatRow, hit: ChatSearchHit) => JSX.Element;
  /** Keep only hits living in this chat-list section (the Lifecycle pages). */
  section?: ChatSearchHit['section'];
}): JSX.Element {
  const fullText = useUiStore((s) => s.searchFullText);
  const setFullText = useUiStore((s) => s.setSearchFullText);
  const archivedBox = useUiStore((s) => s.searchIncludeArchived);
  const setArchivedBox = useUiStore((s) => s.setSearchIncludeArchived);
  // The Archived page is searching archived chats by definition; elsewhere the
  // box decides.
  const includeArchived = section === 'archived' || archivedBox;
  const hiddenBox = useUiStore((s) => s.searchIncludeHidden);
  const setHiddenBox = useUiStore((s) => s.setSearchIncludeHidden);
  // Likewise the Hidden page searches hidden chats by definition.
  const includeHidden = section === 'hidden' || hiddenBox;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The query a "More results" fetch is running for — keyed by query so a new
  // query never inherits a busy button.
  const [moreFor, setMoreFor] = useState<string | null>(null);
  // Bumped for every query; a response only lands if it still matches.
  const genRef = useRef(0);

  useEffect(() => {
    const gen = ++genRef.current;
    // A "More results" page still in flight belongs to the search this replaces;
    // its answer will be discarded, so its busy state must not outlive it.
    setMoreFor(null);
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setFailure(null);
      api
        .searchChats(query, {
          limit: PAGE,
          fullText,
          includeArchived,
          includeHidden,
          signal: ctrl.signal,
        })
        .then(
          (r) => {
            if (genRef.current !== gen) return;
            setLoaded({
              query,
              fullText,
              includeArchived,
              includeHidden,
              hits: r.hits,
              hosts: r.hosts,
              nextOffset: r.nextOffset,
            });
          },
          (e: unknown) => {
            if (genRef.current !== gen) return;
            setFailure({ query, message: messageOf(e) });
          },
        );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, fullText, includeArchived, includeHidden]);

  // A result set is for one query AND one scope; flipping the box orphans it.
  const settled =
    loaded !== null &&
    loaded.query === query &&
    loaded.fullText === fullText &&
    loaded.includeArchived === includeArchived &&
    loaded.includeHidden === includeHidden
      ? loaded
      : null;
  const failed = failure !== null && failure.query === query ? failure : null;

  function loadMore(): void {
    if (settled === null || settled.nextOffset === null) return;
    const gen = genRef.current;
    const q = settled.query;
    setMoreFor(q);
    api
      .searchChats(q, {
        limit: PAGE,
        offset: settled.nextOffset,
        fullText,
        includeArchived,
        includeHidden,
      })
      .then(
        (r) => {
          if (genRef.current !== gen) return;
          setLoaded((prev) =>
            prev !== null && prev.query === q
              ? {
                  query: q,
                  fullText,
                  includeArchived,
                  includeHidden,
                  hits: appendHits(prev.hits, r.hits),
                  hosts: r.hosts,
                  nextOffset: r.nextOffset,
                }
              : prev,
          );
          setMoreFor(null);
        },
        (e: unknown) => {
          if (genRef.current !== gen) return;
          setFailure({ query: q, message: messageOf(e) });
          setMoreFor(null);
        },
      );
  }

  const chats = useChatStore((s) => s.chats);
  const waiting = settled === null && failed === null;
  const settledHits = useMemo(
    () =>
      (settled?.hits ?? []).filter(
        (h) => h.section !== 'manager' && (section === undefined || h.section === section),
      ),
    [settled, section],
  );
  const local = useMemo(
    () =>
      waiting
        ? localSearchHits(Object.values(chats), query, fullText).filter(
            (h) =>
              h.section !== 'manager' &&
              (section === undefined || h.section === section) &&
              (includeArchived || h.section !== 'archived') &&
              (includeHidden || h.section !== 'hidden'),
          )
        : [],
    [waiting, chats, query, fullText, includeArchived, includeHidden, section],
  );

  // A host is named by what the surface already calls it (its self-reported
  // hostName, the same label the chat header and banners use), then by the
  // name the server returned, then by its id.
  const presence = usePresenceStore((s) => s.hosts);
  const serverNames = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const h of settled?.hosts ?? []) m.set(h.hostId, h.hostName);
    return m;
  }, [settled]);
  const hostName = (hostId: string): string =>
    presence[hostId]?.host?.hostName ?? serverNames.get(hostId) ?? hostId;

  const drawHit = (hit: ChatSearchHit, testId: string): JSX.Element => {
    const row = chats[hit.chatId];
    return row !== undefined && renderRow !== undefined ? (
      <div
        key={hit.chatId}
        data-testid={testId}
        data-chat-id={hit.chatId}
        className="search-hit-wrap"
      >
        {renderRow(row, hit)}
      </div>
    ) : (
      <SearchHitRow key={hit.chatId} hit={hit} hostName={hostName(hit.hostId)} testId={testId} />
    );
  };

  const errorRow =
    failed === null ? null : (
      <div className="empty-hint" data-testid="chat-search-error">
        Search failed: {failed.message}
      </div>
    );

  return (
    <section className="sb-search-results" data-testid="chat-search-results">
      <label className="sb-search-scope">
        <input
          type="checkbox"
          data-testid="chat-search-fulltext"
          checked={fullText}
          onChange={(e) => setFullText(e.target.checked)}
        />
        Full text
      </label>
      {section === undefined ? (
        <label className="sb-search-scope">
          <input
            type="checkbox"
            data-testid="chat-search-archived"
            checked={archivedBox}
            onChange={(e) => setArchivedBox(e.target.checked)}
          />
          Archived
        </label>
      ) : null}
      {section === undefined ? (
        <label className="sb-search-scope">
          <input
            type="checkbox"
            data-testid="chat-search-hidden"
            checked={hiddenBox}
            onChange={(e) => setHiddenBox(e.target.checked)}
          />
          Hidden
        </label>
      ) : null}
      {waiting ? (
        <>
          <div className="sb-search-status" data-testid="chat-search-searching">
            Searching…
          </div>
          {local.map((hit) => drawHit(hit, 'chat-search-local-hit'))}
        </>
      ) : null}
      {settled === null ? errorRow : null}
      {settled !== null ? (
        <>
          {settledHits.length === 0 ? (
            <div className="empty-hint" data-testid="chat-search-empty">
              No chats match “{query}”.
            </div>
          ) : (
            settledHits.map((hit) => drawHit(hit, 'chat-search-hit'))
          )}
          {settled.nextOffset !== null ? (
            <button
              type="button"
              className="sb-search-more"
              data-testid="chat-search-more"
              disabled={moreFor === query}
              onClick={loadMore}
            >
              More results
            </button>
          ) : null}
          {errorRow}
          {settled.hosts.map((h) => {
            const text = hostMarkerText(h, hostName(h.hostId));
            return text === null ? null : (
              <div
                key={h.hostId}
                className="empty-hint sb-search-host"
                data-testid={`chat-search-host-${h.hostId}`}
                data-state={h.state}
              >
                {text}
              </div>
            );
          })}
        </>
      ) : null}
    </section>
  );
}

function Marked({
  text,
  ranges,
}: {
  text: string;
  ranges: readonly (readonly [number, number])[];
}): JSX.Element {
  return (
    <>
      {highlightSegments(text, ranges).map((seg, i) =>
        seg.marked ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
      )}
    </>
  );
}

/** The matched snippet, drawn as a chat row's secondary line. Nothing for a name-only hit. */
export function SearchMatchLine({ hit }: { hit: ChatSearchHit }): JSX.Element | null {
  if (hit.snippet === null) return null;
  return (
    <span className="search-snippet" data-testid="chat-search-snippet">
      {hit.snippet.role === 'user' ? <span className="search-role">You: </span> : null}
      <Marked text={hit.snippet.text} ranges={hit.snippet.highlights} />
    </span>
  );
}

function SearchHitRow({
  hit,
  hostName,
  testId,
}: {
  hit: ChatSearchHit;
  hostName: string;
  testId: string;
}): JSX.Element {
  const title = hit.name ?? hit.preview ?? 'New chat';
  const when = hit.snippet?.createdAt ?? hit.lastUpdated;
  const meta = [
    hostName,
    sectionLabel(hit),
    hit.jobId !== null ? 'Automation' : null,
    relativeTime(when, { futureLabel: 'just now' }),
  ]
    .filter((p): p is string => p !== null && p !== '')
    .join(' · ');
  const ref: Ref = { kind: 'chat', chatId: hit.chatId };
  const seq = searchHitSeq(hit);
  const open = useOpenable(ref, 'here', seq);
  const active = useLayoutStore((s) => visibleChatIds(s).includes(hit.chatId));
  return (
    <>
      <a
        href={hrefOf(ref, seq)}
        className={`sb-row search-hit${active ? ' active' : ''}`}
        data-testid={testId}
        data-chat-id={hit.chatId}
        title={title}
        onClick={open.onClick}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        <span className="name">
          {hit.name !== null ? <Marked text={hit.name} ranges={hit.nameHighlights} /> : title}
        </span>
        {hit.snippet !== null ? (
          <span className="search-snippet" data-testid="chat-search-snippet">
            {hit.snippet.role === 'user' ? <span className="search-role">You: </span> : null}
            <Marked text={hit.snippet.text} ranges={hit.snippet.highlights} />
          </span>
        ) : null}
        <span className="search-meta">
          {meta}
          {hit.messageMatches > 1 ? (
            <span className="search-more-count"> · +{hit.messageMatches - 1} more</span>
          ) : null}
        </span>
      </a>
      {open.menu}
    </>
  );
}
