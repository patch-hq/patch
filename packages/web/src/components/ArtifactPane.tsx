// ArtifactPane — a published artifact open as a tab (spec/14 § Artifacts). A
// slim address row (reload, the artifact's title and file, open in the real
// browser) over the page in a sandboxed frame. The page reloads itself when the
// agent republishes it.
//
// The top bar's back and forward act inside the frame: the page is cross-origin
// (served sandboxed), so the served page's own shim reports whether it can go
// either way and performs the move when asked (`server/src/artifacts.ts`).

import { SandboxedFrame } from './SandboxedFrame.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { AppWindow, ExternalLink, RotateCw } from 'lucide-react';
import { asksForLink, pageLink, useChatStore } from '@patch/client';
import { onArtifactRefresh } from '../lib/artifactRefresh.js';
import { LoadState } from './LoadState.js';
import { useQueryView } from '../lib/useQueryView.js';
import { useQuery } from '@tanstack/react-query';
import { artifactQuery } from '../lib/artifactQuery.js';
import { openRefInNewWindow } from '../lib/newWindow.js';
import { serverOrigin, serverUrl } from '../lib/serverOrigin.js';
import { FileError } from './ServerFile.js';
import { ArtifactFind, isFindChord } from './ArtifactFind.js';
import { ArtifactAsk } from './PageAsk.js';
import { ArtifactShare } from './ArtifactShare.js';

/** Last scroll position per artifact: the pane unmounts when its tab is left, and the page
 * would otherwise reload at the top. */
const savedScroll = new Map<string, { x: number; y: number }>();

/** The tab holds only the ids; the server says where the page is served. */
export function ArtifactPane({
  chatId,
  artifactId,
}: {
  chatId: string;
  artifactId: string;
}): JSX.Element {
  const read = useQuery(artifactQuery(chatId, artifactId));
  const { data } = read;
  const { view, retry } = useQueryView(read, artifactQuery(chatId, artifactId).queryKey);
  if (!data) {
    return (
      <div
        className="artifact-pane"
        data-testid={view === 'failed' ? 'artifact-pane-error' : 'artifact-pane-loading'}
      >
        <LoadState
          view={view}
          failed={{ text: `Artifact unavailable: ${read.error?.message ?? ''}` }}
          onRetry={retry}
        />
      </div>
    );
  }
  return <ArtifactFrame chatId={chatId} artifactId={artifactId} served={data} />;
}

function ArtifactFrame({
  chatId,
  artifactId,
  served,
}: {
  chatId: string;
  artifactId: string;
  served: { title: string; path: string; url: string };
}): JSX.Element {
  const { url } = served;
  const entry = useChatStore((s) =>
    s.timelines[chatId]?.find((e) => e.kind === 'artifact' && e.artifactId === artifactId),
  );
  const title = entry?.artifactTitle ?? served.title;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const pathname = new URL(url, serverOrigin()).pathname;
  // The first link draws the frame; later ones go straight to it, keeping its history.
  const [src, setSrc] = useState<string | null>(null);
  const latest = useRef('');
  const [linkError, setLinkError] = useState<string | null>(null);
  // Every load asks for a new link: the last may have run out or been turned off.
  const load = useCallback((): void => {
    pageLink(url).then(
      (link) => {
        latest.current = serverUrl(link);
        setLinkError(null);
        if (frameRef.current) frameRef.current.src = latest.current;
        else setSrc(latest.current);
      },
      (e: Error) => setLinkError(e.message),
    );
  }, [url]);
  useEffect(() => load(), [load]);

  useEffect(() => {
    function onMessage(e: MessageEvent): void {
      if (e.source !== frameRef.current?.contentWindow) return;
      if (asksForLink(e.data)) load();
      const d = e.data as {
        type?: string;
        x?: number;
        y?: number;
      };
      if (d?.type === 'patch:artifact-scroll')
        savedScroll.set(artifactId, { x: d.x ?? 0, y: d.y ?? 0 });
      else if (d?.type === 'patch:artifact-find-open') setFindOpen(true);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [artifactId, load]);

  const restoreScroll = (): void => {
    const pos = savedScroll.get(artifactId);
    if (pos)
      frameRef.current?.contentWindow?.postMessage(
        { type: 'patch:artifact-restore-scroll', ...pos },
        '*',
      );
  };

  useEffect(
    () =>
      onArtifactRefresh((republished) => {
        if (republished === pathname) load();
      }),
    [pathname, load],
  );

  return (
    <div
      className="artifact-pane"
      data-testid="artifact-pane"
      onKeyDown={(e) => {
        if (!isFindChord(e.nativeEvent)) return;
        e.preventDefault();
        setFindOpen(true);
      }}
    >
      <div className="artifact-pane-bar" data-testid="artifact-pane-bar">
        <button
          type="button"
          className="icon-btn artifact-pane-btn"
          aria-label="Reload"
          title="Reload"
          data-testid="artifact-pane-reload"
          onClick={load}
        >
          <RotateCw size={14} aria-hidden />
        </button>
        <div className="artifact-pane-address" data-testid="artifact-pane-address">
          <span className="artifact-pane-title">{title}</span>
          <span className="artifact-pane-file">{entry?.artifactPath ?? served.path}</span>
        </div>
        <ArtifactShare chatId={chatId} artifactId={artifactId} />
        <button
          type="button"
          className="icon-btn artifact-pane-btn"
          aria-label="Open in new window"
          title="Open in new window"
          data-testid="artifact-pane-new-window"
          onClick={() => openRefInNewWindow({ kind: 'artifact', chatId, artifactId })}
        >
          <AppWindow size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="icon-btn artifact-pane-btn"
          aria-label="Open in browser"
          title="Open in browser"
          data-testid="artifact-pane-external"
          disabled={src === null}
          onClick={() => window.open(latest.current, '_blank', 'noopener')}
        >
          <ExternalLink size={14} aria-hidden />
        </button>
      </div>
      {findOpen && <ArtifactFind frameRef={frameRef} onClose={() => setFindOpen(false)} />}
      <ArtifactAsk address={url} frameRef={frameRef} />
      <FileError error={linkError} />
      {src === null ? null : (
        <SandboxedFrame
          ref={frameRef}
          className="artifact-pane-frame"
          data-testid="artifact-pane-frame"
          src={src}
          onLoad={restoreScroll}
          label={title}
        />
      )}
    </div>
  );
}
