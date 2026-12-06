import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { useChatStore } from '../../../stores/chatStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { getDesktopBridge } from '../../../lib/desktopBridge.js';
import { Download, ExternalLink, FileText, FolderOpen } from 'lucide-react';
import { ImageLightbox } from '../../../components/ImageLightbox.js';
import { thumbUrl } from '../../../lib/thumbUrl.js';
import { CopyImageButton } from '../messageParts.js';
import { ChatVideo } from './ChatVideo.js';
import { formatBytes } from './blobs.js';

/** What `view_file` hands back: where the rendered page lives, and what it is. */
interface ViewFileView {
  kind: 'image' | 'pdf' | 'audio' | 'video' | 'html' | 'file';
  /** Server-relative URL of the wrapped page (`/api/chats/:id/artifact/:aid`). */
  url: string;
  name: string;
  /** An image's real pixel size, so its box is held before it loads. */
  width?: number | undefined;
  height?: number | undefined;
  /** A downloadable file's size in bytes. */
  size?: number | undefined;
  /** A `file`'s inline preview page, when the host could build one. */
  previewUrl?: string | undefined;
  /** Why a previewable file has no preview. */
  previewError?: string | undefined;
  /** Where the file sits on the host's disk — what open file / open folder act on. */
  absPath?: string | undefined;
}

/**
 * Parse a `view_file` tool result. The host returns a SMALL json ack (the
 * point of the tool is that the bytes go to the screen, not into Claude's
 * context), which reaches the UI inside MCP's `{ content: [{ type: 'text',
 * text }] }` envelope — unwrapped here, with the bare-object shape also
 * accepted so a direct host payload renders the same.
 *
 * A live chat delivers the BARE content-block array, not the envelope:
 * `chatRunner.ts` sets `ChatToolResultEvent.result` to the SDK block's own
 * `content` (see the comment on that field in `packages/wire/src/events.ts`),
 * so the `{ content }` wrapper is already gone by the time a surface sees it.
 * Accept the array too, or every real `view_file` falls through to an
 * ordinary tool row and the file is never shown.
 */
export function viewFilePayload(result: unknown): ViewFileView | null {
  const direct = asViewFile(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asViewFile(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a `view_file` ack is always valid JSON, so a block
      // that isn't simply is not the ack. No fallback rendering.
    }
  }
  return null;
}

function asViewFile(value: unknown): ViewFileView | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const kind = v['kind'];
  const url = v['url'];
  const name = v['name'];
  if (
    kind !== 'image' &&
    kind !== 'pdf' &&
    kind !== 'audio' &&
    kind !== 'video' &&
    kind !== 'html' &&
    kind !== 'file'
  )
    return null;
  if (typeof url !== 'string' || !url.startsWith('/api/')) return null;
  if (typeof name !== 'string' || name.length === 0) return null;
  const width = typeof v['width'] === 'number' ? v['width'] : undefined;
  const height = typeof v['height'] === 'number' ? v['height'] : undefined;
  const size = typeof v['size'] === 'number' ? v['size'] : undefined;
  const previewUrl =
    typeof v['previewUrl'] === 'string' && v['previewUrl'].startsWith('/api/')
      ? v['previewUrl']
      : undefined;
  const previewError = typeof v['previewError'] === 'string' ? v['previewError'] : undefined;
  const absPath = typeof v['absPath'] === 'string' ? v['absPath'] : undefined;
  return { kind, url, name, width, height, size, previewUrl, previewError, absPath };
}

/**
 * A `view_file` result, rendered where it happened. The page is served from
 * the artifact origin with `Content-Security-Policy: sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox`,
 * and mounted in a `sandbox`ed iframe on top of that — an agent-named file
 * cannot reach the SPA's credential from either side of the boundary.
 *
 * An image is shown at a readable size and expands; an HTML file gets a taller
 * frame, since a page needs room to be a page.
 */
export function ViewFileCard({
  view,
  chatId,
}: {
  view: ViewFileView;
  chatId: string;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const isImage = view.kind === 'image';
  const chatHostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
  const chatFolder = useChatStore((st) => st.chats[chatId]?.folder ?? '');
  const bridge = getDesktopBridge();
  const localHostBridge = bridge?.localHost;
  const openPathBridge = bridge?.openPath;
  const [localHostId, setLocalHostId] = useState<string | null>(null);
  useEffect(() => {
    if (localHostBridge === undefined || openPathBridge === undefined) return;
    let live = true;
    localHostBridge.status().then(
      (st) => {
        if (live) setLocalHostId(st.hostId);
      },
      (err: unknown) => console.error('local host status failed', err),
    );
    return () => {
      live = false;
    };
  }, [localHostBridge, openPathBridge]);
  // Open file / open folder act on the disk the file was written to, so they
  // are offered only when this Mac's own host owns the chat.
  const canOpen =
    view.absPath !== undefined &&
    openPathBridge !== undefined &&
    localHostId !== null &&
    localHostId === chatHostId;
  const open = (mode: 'file' | 'folder'): void => {
    setOpenError(null);
    (openPathBridge as NonNullable<typeof openPathBridge>)(view.absPath as string, mode).catch(
      (err: unknown) => setOpenError(err instanceof Error ? err.message : String(err)),
    );
  };
  const revealButton = canOpen ? (
    <button
      type="button"
      className="view-file-download"
      data-testid="view-file-open-folder"
      aria-label={`Open folder containing ${view.name}`}
      title="Open folder"
      onClick={() => open('folder')}
    >
      <FolderOpen size={14} aria-hidden />
    </button>
  ) : null;
  const openErrorBox =
    openError !== null ? (
      <div className="view-file-error" data-testid="view-file-open-error" role="alert">
        {openError}
      </div>
    ) : null;
  if (view.kind === 'file') {
    // A file inside the chat's folder opens in a Patch tab (files are served
    // relative to that folder); anything outside keeps the card alone.
    const root = chatFolder.replace(/\/+$/, '');
    const tabPath =
      view.absPath !== undefined && root !== '' && view.absPath.startsWith(root + '/')
        ? view.absPath.slice(root.length + 1)
        : null;
    return (
      <div className="view-file view-file-file" data-testid="view-file" data-kind="file">
        <div className={`view-file-bar${view.previewUrl ? ' has-preview' : ''}`}>
          <FileText size={14} aria-hidden />
          <span className="view-file-name" data-testid="view-file-filename">
            {view.name}
          </span>
          {view.size !== undefined ? (
            <span className="view-file-size" data-testid="view-file-size">
              {formatBytes(view.size)}
            </span>
          ) : null}
          {tabPath !== null ? (
            <button
              type="button"
              className="view-file-download"
              data-testid="view-file-open-tab"
              aria-label={`Open ${view.name} in a tab`}
              title="Open in a tab"
              onClick={() =>
                useUiStore
                  .getState()
                  .openFileInBrowser(
                    { chatId, path: tabPath, name: view.name },
                    { placement: 'tab' },
                  )
              }
            >
              <FileText size={14} aria-hidden />
            </button>
          ) : null}
          {canOpen ? (
            <>
              <button
                type="button"
                className="view-file-download"
                data-testid="view-file-open-file"
                aria-label={`Open ${view.name}`}
                title="Open file"
                onClick={() => open('file')}
              >
                <ExternalLink size={14} aria-hidden />
              </button>
              {revealButton}
            </>
          ) : null}
          <a
            className="view-file-download"
            href={view.url}
            download={view.name}
            data-testid="view-file-download"
            aria-label={`Download ${view.name}`}
            title="Download"
          >
            <Download size={14} aria-hidden />
          </a>
        </div>
        {openErrorBox}
        {view.previewError !== undefined ? (
          <div className="view-file-error" data-testid="view-file-preview-error" role="alert">
            No preview: {view.previewError}
          </div>
        ) : null}
        {view.previewUrl !== undefined ? (
          <iframe
            className={`view-file-frame view-file-preview${expanded ? ' expanded' : ''}`}
            data-testid="view-file-preview"
            src={view.previewUrl}
            title={`Preview of ${view.name}`}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            loading="lazy"
          />
        ) : null}
        {view.previewUrl !== undefined ? (
          <button
            type="button"
            className="view-file-more"
            data-testid="view-file-preview-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        ) : null}
      </div>
    );
  }
  if (view.kind === 'audio') {
    return (
      <div className="view-file view-file-audio" data-testid="view-file" data-kind="audio">
        <div className="view-file-bar">
          <span className="view-file-name">{view.name}</span>
          {revealButton}
          <a
            className="view-file-download"
            href={view.url}
            download={view.name}
            data-testid="view-file-download"
            aria-label={`Download ${view.name}`}
            title="Download"
          >
            <Download size={14} aria-hidden />
          </a>
        </div>
        {openErrorBox}
        <audio
          className="view-file-audio-player"
          data-testid="view-file-audio"
          src={view.url}
          controls
          preload="metadata"
        />
      </div>
    );
  }
  return (
    <div
      className={`view-file view-file-${view.kind}${expanded ? ' expanded' : ''}`}
      data-testid="view-file"
      data-kind={view.kind}
      data-expanded={expanded}
    >
      <div className="view-file-bar">
        {isImage ? (
          <span className="view-file-name">{view.name}</span>
        ) : (
          <button
            type="button"
            className="view-file-name"
            data-testid="view-file-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? 'Shrink' : 'Expand'}
          >
            {view.name}
          </button>
        )}
        {isImage ? (
          <CopyImageButton url={view.url} className="view-file-download view-file-copy" />
        ) : null}
        {revealButton}
        <a
          className="view-file-open"
          href={view.url}
          target="_blank"
          rel="noreferrer"
          data-testid="view-file-open"
        >
          <ExternalLink size={13} aria-hidden />
        </a>
      </div>
      {openErrorBox}
      {isImage ? (
        <button
          type="button"
          className="view-file-img-btn"
          data-testid="view-file-image"
          aria-label={`View ${view.name}`}
          onClick={() => setLightboxOpen(true)}
        >
          <img
            className="view-file-img"
            src={thumbUrl(view.url)}
            alt={view.name}
            loading="lazy"
            decoding="async"
            {...(view.width !== undefined ? { width: view.width } : {})}
            {...(view.height !== undefined ? { height: view.height } : {})}
          />
        </button>
      ) : view.kind === 'video' ? (
        <ChatVideo url={view.url} />
      ) : (
        <iframe
          className="view-file-frame"
          data-testid="view-file-frame"
          src={view.url}
          title={view.name}
          // A PDF is raw application/pdf, not agent-authored markup, and the
          // browser's PDF viewer will not start inside a sandboxed frame.
          {...(view.kind === 'pdf'
            ? {}
            : { sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox' })}
          loading="lazy"
        />
      )}
      {isImage && lightboxOpen ? (
        <ImageLightbox url={view.url} alt={view.name} onClose={() => setLightboxOpen(false)} />
      ) : null}
    </div>
  );
}
