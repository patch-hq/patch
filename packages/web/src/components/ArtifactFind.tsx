// Find in an artifact tab. The page is cross-origin, so its text is out of the
// app's reach: the bar sends the query to the page's shim, which searches in
// place and reports whether anything matched (`server/src/artifacts.ts`).

import type { JSX, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

export function isFindChord(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f';
}

export function ArtifactFind({
  frameRef,
  onClose,
}: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  onClose: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(true);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    function onMessage(e: MessageEvent): void {
      if (e.source !== frameRef.current?.contentWindow) return;
      const d = e.data as { type?: string; found?: boolean };
      if (d?.type === 'patch:artifact-find-result') setFound(d.found === true);
    }
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      frameRef.current?.contentWindow?.postMessage({ type: 'patch:artifact-find', query: '' }, '*');
    };
  }, [frameRef]);

  const search = (text: string, backwards: boolean): void =>
    frameRef.current?.contentWindow?.postMessage(
      { type: 'patch:artifact-find', query: text, backwards },
      '*',
    );

  return (
    <div className="artifact-find" data-testid="artifact-find" role="search">
      <input
        ref={inputRef}
        className="artifact-find-input"
        data-testid="artifact-find-input"
        aria-label="Find in page"
        placeholder="Find in page"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setFound(true);
          search(e.target.value, false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            search(query, e.shiftKey);
          }
        }}
      />
      {!found && (
        <span className="artifact-find-none" data-testid="artifact-find-none">
          No matches
        </span>
      )}
      <button type="button" aria-label="Previous match" onClick={() => search(query, true)}>
        ↑
      </button>
      <button type="button" aria-label="Next match" onClick={() => search(query, false)}>
        ↓
      </button>
      <button type="button" aria-label="Close find" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
