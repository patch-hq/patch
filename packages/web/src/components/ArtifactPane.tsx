// ArtifactPane — a published artifact open as a tab (spec/14 § Artifacts). A
// slim address row (reload, the artifact's title and file, open in the real
// browser) over the page in a sandboxed frame. The page reloads itself when the
// agent republishes it.
//
// The top bar's back and forward act inside the frame: the page is cross-origin
// (served sandboxed), so the served page's own shim reports whether it can go
// either way and performs the move when asked (`server/src/artifacts.ts`).

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { AppWindow, ExternalLink, RotateCw } from 'lucide-react';
import { useChatStore } from '@patch/client';
import { onArtifactRefresh } from '../lib/artifactRefresh.js';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { openRefInNewWindow } from '../lib/newWindow.js';
import { serverOrigin } from '../lib/serverOrigin.js';
import { ArtifactFind, isFindChord } from './ArtifactFind.js';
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
  const { data, error } = useQuery({
    queryKey: ['artifact', chatId, artifactId],
    queryFn: () => api.getChatArtifact(chatId, artifactId),
  });
  if (error) {
    return (
      <div className="artifact-pane" data-testid="artifact-pane-error">
        Artifact unavailable: {(error as Error).message}
      </div>
    );
  }
  if (!data) return <div className="artifact-pane" data-testid="artifact-pane-loading" />;
  return <ArtifactFrame chatId={chatId} artifactId={artifactId} url={data.url} />;
}

function ArtifactFrame({
  chatId,
  artifactId,
  url,
}: {
  chatId: string;
  artifactId: string;
  url: string;
}): JSX.Element {
  const entry = useChatStore((s) =>
    s.timelines[chatId]?.find((e) => e.kind === 'artifact' && e.artifactId === artifactId),
  );
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const absolute = new URL(url, serverOrigin());

  const href = absolute.toString();
  const pathname = absolute.pathname;
  const reload = (): void => {
    const frame = frameRef.current;
    if (frame) frame.src = href;
  };

  useEffect(() => {
    function onMessage(e: MessageEvent): void {
      if (e.source !== frameRef.current?.contentWindow) return;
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
  }, [artifactId]);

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
        const frame = frameRef.current;
        if (republished === pathname && frame) frame.src = href;
      }),
    [pathname, href],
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
          onClick={reload}
        >
          <RotateCw size={14} aria-hidden />
        </button>
        <div className="artifact-pane-address" data-testid="artifact-pane-address">
          <span className="artifact-pane-title">{entry?.artifactTitle ?? 'Artifact'}</span>
          <span className="artifact-pane-file">{entry?.artifactPath ?? ''}</span>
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
          onClick={() => window.open(new URL(pathname, absolute).href, '_blank', 'noopener')}
        >
          <ExternalLink size={14} aria-hidden />
        </button>
      </div>
      {findOpen && <ArtifactFind frameRef={frameRef} onClose={() => setFindOpen(false)} />}
      <iframe
        ref={frameRef}
        className="artifact-pane-frame"
        data-testid="artifact-pane-frame"
        src={href}
        onLoad={restoreScroll}
        aria-label={entry?.artifactTitle ?? 'Artifact'}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}
