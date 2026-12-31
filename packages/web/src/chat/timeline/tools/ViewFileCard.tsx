import type { JSX } from 'react';
import { SandboxedFrame } from '../../../components/SandboxedFrame.js';
import { useEffect, useRef, useState } from 'react';
import { useChatStore, useOpenPreview, viewFilePreview, type ViewFileView } from '@patch/client';
import { getDesktopBridge } from '../../../lib/desktopBridge.js';
import { Download, ExternalLink, FileText, FolderOpen, Maximize2 } from 'lucide-react';
import { thumbUrl } from '../../../lib/thumbUrl.js';
import { CopyImageButton } from '../messageParts.js';
import { ChatVideo } from './ChatVideo.js';
import { OpenInFiles } from '../../../files/OpenInFiles.js';
import { formatBytes } from './blobs.js';
import { ArtifactAsk } from '../../../components/PageAsk.js';
import { FileError, ServerFile, useFileUrl, usePageUrl } from '../../../components/ServerFile.js';

/** A `view_file` result, rendered where it happened. */
export function ViewFileCard({
  view,
  chatId,
}: {
  view: ViewFileView;
  chatId: string;
}): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const openPreview = useOpenPreview();
  const preview = viewFilePreview(view);
  const [openError, setOpenError] = useState<string | null>(null);
  // Set once open/reveal reports the path is gone: both buttons then stay disabled.
  const [fileGone, setFileGone] = useState(false);
  const isImage = view.kind === 'image';
  // An HTML page saves its own state, so its link may write; every other file's only reads.
  const isPage = view.kind === 'html';
  const pageRef = useRef<HTMLIFrameElement | null>(null);
  const file = useFileUrl(isPage ? null : view.url);
  const page = usePageUrl(isPage ? view.url : null);
  const thumb = useFileUrl(isImage ? thumbUrl(view.url) : null);
  const href = isPage ? page.url : file.url;
  const linkError = <FileError error={file.error ?? page.error ?? thumb.error} />;
  const chatHostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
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
  // Open file / open folder act on the disk the file was written to, so they are offered only when this Mac's own host owns the chat.
  const canOpen =
    view.absPath !== undefined &&
    openPathBridge !== undefined &&
    localHostId !== null &&
    localHostId === chatHostId;
  const open = (mode: 'file' | 'folder'): void => {
    setOpenError(null);
    (openPathBridge as NonNullable<typeof openPathBridge>)(view.absPath as string, mode).catch(
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('no longer exists')) {
          setFileGone(true);
          setOpenError('This file has been moved or deleted. You can still download the copy.');
        } else setOpenError(msg);
      },
    );
  };
  const revealButton = canOpen ? (
    <button
      type="button"
      className="view-file-download"
      data-testid="view-file-open-folder"
      aria-label={`Open folder containing ${view.name}`}
      title="Open folder"
      disabled={fileGone}
      onClick={() => open('folder')}
    >
      <FolderOpen size={14} aria-hidden />
    </button>
  ) : null;
  const fullScreenButton = preview ? (
    <button
      type="button"
      className="view-file-download"
      data-testid="view-file-full-screen"
      aria-label={`View ${view.name} full screen`}
      title="Full screen"
      onClick={() => openPreview(preview.url)}
    >
      <Maximize2 size={14} aria-hidden />
    </button>
  ) : null;
  const openErrorBox =
    openError !== null ? (
      <div className="view-file-error" data-testid="view-file-open-error" role="alert">
        {openError}
      </div>
    ) : null;
  if (view.kind === 'file') {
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
          {fullScreenButton}
          {view.absPath !== undefined ? (
            <OpenInFiles chatId={chatId} path={view.absPath} testId="view-file-in-files" />
          ) : null}
          {canOpen ? (
            <>
              <button
                type="button"
                className="view-file-download"
                data-testid="view-file-open-file"
                aria-label={`Open ${view.name}`}
                title="Open file"
                disabled={fileGone}
                onClick={() => open('file')}
              >
                <ExternalLink size={14} aria-hidden />
              </button>
              {revealButton}
            </>
          ) : null}
          <a
            className="view-file-download"
            href={href}
            download={view.name}
            data-testid="view-file-download"
            aria-label={`Download ${view.name}`}
            title="Download"
          >
            <Download size={14} aria-hidden />
          </a>
        </div>
        {openErrorBox}
        {linkError}
        {view.previewError !== undefined ? (
          <div className="view-file-error" data-testid="view-file-preview-error" role="alert">
            No preview: {view.previewError}
          </div>
        ) : null}
        {view.previewUrl !== undefined ? (
          <ServerFile address={view.previewUrl}>
            {(src) =>
              src === undefined ? null : (
                <SandboxedFrame
                  className={`view-file-frame view-file-preview${expanded ? ' expanded' : ''}`}
                  data-testid="view-file-preview"
                  src={src}
                  label={`Preview of ${view.name}`}
                  scripts={false}
                  loading="lazy"
                />
              )
            }
          </ServerFile>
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
            href={href}
            download={view.name}
            data-testid="view-file-download"
            aria-label={`Download ${view.name}`}
            title="Download"
          >
            <Download size={14} aria-hidden />
          </a>
        </div>
        {openErrorBox}
        {linkError}
        <audio
          className="view-file-audio-player"
          data-testid="view-file-audio"
          src={href}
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
        {isImage || view.kind === 'pdf' ? (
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
        {isPage ? fullScreenButton : null}
        {revealButton}
        <a
          className="view-file-open"
          href={href}
          target="_blank"
          rel="noreferrer"
          data-testid="view-file-open"
        >
          <ExternalLink size={13} aria-hidden />
        </a>
      </div>
      {openErrorBox}
      {linkError}
      {isPage ? <ArtifactAsk address={view.url} frameRef={pageRef} /> : null}
      {isImage ? (
        <button
          type="button"
          className="view-file-img-btn"
          data-testid="view-file-image"
          aria-label={`View ${view.name}`}
          onClick={() => openPreview(view.url)}
        >
          <img
            className="view-file-img"
            src={thumb.url}
            alt={view.name}
            loading="lazy"
            decoding="async"
            {...(view.width !== undefined ? { width: view.width } : {})}
            {...(view.height !== undefined ? { height: view.height } : {})}
          />
        </button>
      ) : view.kind === 'pdf' || href === undefined ? null : view.kind === 'video' ? (
        <ChatVideo url={href} file={view.url} />
      ) : (
        <SandboxedFrame
          ref={pageRef}
          className="view-file-frame"
          data-testid="view-file-frame"
          src={href}
          label={view.name}
          loading="lazy"
        />
      )}
    </div>
  );
}
