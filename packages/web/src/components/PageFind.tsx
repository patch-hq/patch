// Find in this page (spec/14 § Find in page). ⌘F over a chat transcript or the
// Settings pages opens this bar; it highlights every match in the root it is
// given, Enter / ⇧Enter step through them, Esc closes. The browser's own find
// bar cannot be used here: the desktop shell has none.

import type { JSX, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isEditorFindTarget } from '../lib/searchTarget.js';
import { clearFind, findRanges, paintFind, revealRange, stepIndex } from '../lib/chatFind.js';

export function PageFind({
  streamRef,
  label,
  onOpen,
}: {
  /** The scrolling element whose text is searched. */
  streamRef: RefObject<HTMLElement | null>;
  /** What is being searched, e.g. "chat": names the input. */
  label: string;
  /** Called as the bar opens — the page mounts the whole transcript so every match exists. */
  onOpen?: () => void;
}): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(-1);
  const [contentVersion, setContentVersion] = useState(0);
  const rangesRef = useRef<Range[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        if (isEditorFindTarget(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        onOpenRef.current?.();
        setOpen(true);
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Matches are collected from the live DOM, so any change under the root while
  // the bar is open (a reply streaming in, a settings page finishing its load)
  // re-collects them. Bursts of mutations coalesce into one pass per frame.
  useEffect(() => {
    const root = streamRef.current;
    if (!open || root === null) return;
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setContentVersion((v) => v + 1);
      });
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [open, streamRef]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    clearFind();
  }, []);

  // Re-collect matches when the query or transcript changes. A new query (or a
  // reopened bar) starts at the first match; the transcript merely growing — a
  // reply streaming in — keeps whichever match the reader had stepped to.
  const searchedRef = useRef<{ open: boolean; query: string }>({ open: false, query: '' });
  useEffect(() => {
    const root = streamRef.current;
    if (!open || root === null) {
      searchedRef.current = { open: false, query: '' };
      return;
    }
    const ranges = findRanges(root, query);
    rangesRef.current = ranges;
    setCount(ranges.length);
    const same = searchedRef.current.open && searchedRef.current.query === query;
    searchedRef.current = { open, query };
    setIndex((i) =>
      ranges.length === 0 ? -1 : same ? Math.min(Math.max(i, 0), ranges.length - 1) : 0,
    );
  }, [open, query, contentVersion, streamRef]);

  useEffect(() => {
    const root = streamRef.current;
    if (!open || root === null) return;
    paintFind(rangesRef.current, index);
    const cur = rangesRef.current[index];
    if (cur !== undefined) revealRange(root, cur);
  }, [open, index, count, streamRef]);

  useEffect(() => clearFind, []);

  if (!open) return null;
  const step = (d: 1 | -1): void => setIndex((i) => stepIndex(i, d, count));
  return (
    <div className="chat-find" data-testid="chat-find" role="search">
      <input
        ref={inputRef}
        data-search-input=""
        data-testid="chat-find-input"
        className="chat-find-input"
        value={query}
        aria-label={`Find in ${label}`}
        placeholder={`Find in ${label}`}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="chat-find-count" data-testid="chat-find-count">
        {query.trim() === '' ? '' : count === 0 ? '0' : `${index + 1}/${count}`}
      </span>
      <button
        type="button"
        data-testid="chat-find-prev"
        aria-label="Previous match"
        onClick={() => step(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        data-testid="chat-find-next"
        aria-label="Next match"
        onClick={() => step(1)}
      >
        ↓
      </button>
      <button type="button" data-testid="chat-find-close" aria-label="Close find" onClick={close}>
        ✕
      </button>
    </div>
  );
}
