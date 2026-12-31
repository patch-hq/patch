import type { JSX } from 'react';
import { SandboxedFrame } from '../../../components/SandboxedFrame.js';
import { useEffect, useState } from 'react';
import { linkFilePreview, useChatStore, useOpenPreview, type LinkFileView } from '@patch/client';
import { getDesktopBridge } from '../../../lib/desktopBridge.js';
import { ExternalLink, FileText, FolderOpen, Maximize2 } from 'lucide-react';
import { OpenInFiles } from '../../../files/OpenInFiles.js';
import { formatBytes } from './blobs.js';
import { ServerFile } from '../../../components/ServerFile.js';

/** A `link_file` card: the file's name and where it is, with open / show-in-folder buttons. */
export function LinkFileCard({
  link,
  chatId,
}: {
  link: LinkFileView;
  chatId: string;
}): JSX.Element {
  const [openError, setOpenError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const openPreview = useOpenPreview();
  const preview = linkFilePreview(link);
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
  const canOpen =
    openPathBridge !== undefined && localHostId !== null && localHostId === chatHostId;
  const open = (mode: 'file' | 'folder'): void => {
    setOpenError(null);
    (openPathBridge as NonNullable<typeof openPathBridge>)(link.absPath, mode).catch(
      (err: unknown) => setOpenError(err instanceof Error ? err.message : String(err)),
    );
  };
  const Icon = link.isDirectory ? FolderOpen : FileText;
  return (
    <div className="view-file view-file-file" data-testid="link-file" data-kind="link">
      <div className="view-file-bar">
        <Icon size={14} aria-hidden />
        <span className="view-file-name" data-testid="link-file-name">
          {link.name}
        </span>
        {link.size !== undefined ? (
          <span className="view-file-size" data-testid="link-file-size">
            {formatBytes(link.size)}
          </span>
        ) : null}
        {preview ? (
          <button
            type="button"
            className="view-file-download"
            data-testid="link-file-full-screen"
            aria-label={`View ${link.name} full screen`}
            title="Full screen"
            onClick={() => openPreview(preview.url)}
          >
            <Maximize2 size={14} aria-hidden />
          </button>
        ) : null}
        <OpenInFiles
          chatId={chatId}
          path={link.absPath}
          isDirectory={link.isDirectory}
          testId="link-file-in-files"
        />
        {canOpen ? (
          <>
            <button
              type="button"
              className="view-file-download"
              data-testid="link-file-open"
              aria-label={`Open ${link.name}`}
              title={link.isDirectory ? 'Open folder' : 'Open file'}
              onClick={() => open('file')}
            >
              <ExternalLink size={14} aria-hidden />
            </button>
            {link.isDirectory ? null : (
              <button
                type="button"
                className="view-file-download"
                data-testid="link-file-reveal"
                aria-label={`Show ${link.name} in its folder`}
                title="Show in folder"
                onClick={() => open('folder')}
              >
                <FolderOpen size={14} aria-hidden />
              </button>
            )}
          </>
        ) : null}
      </div>
      <div className="view-file-path" data-testid="link-file-path">
        {link.absPath}
      </div>
      {openError !== null ? (
        <div className="view-file-error" data-testid="link-file-open-error" role="alert">
          {openError}
        </div>
      ) : null}
      {link.previewError !== undefined ? (
        <div className="view-file-error" data-testid="link-file-preview-error" role="alert">
          No preview: {link.previewError}
        </div>
      ) : null}
      {link.previewUrl !== undefined ? (
        <>
          <ServerFile address={link.previewUrl}>
            {(src) =>
              src === undefined ? null : (
                <SandboxedFrame
                  className={`view-file-frame view-file-preview${expanded ? ' expanded' : ''}`}
                  data-testid="link-file-preview"
                  src={src}
                  label={`Preview of ${link.name}`}
                  scripts={false}
                  loading="lazy"
                />
              )
            }
          </ServerFile>
          <button
            type="button"
            className="view-file-more"
            data-testid="link-file-preview-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        </>
      ) : null}
    </div>
  );
}
