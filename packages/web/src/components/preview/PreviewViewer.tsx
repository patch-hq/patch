import { useEffect, useRef, type JSX } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Copy as CopyGlyph,
  Download as DownloadGlyph,
  ExternalLink,
} from 'lucide-react';
import type { Gallery } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { copyImageToClipboard } from '../../lib/copyImage.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../ContextMenu.js';
import { CloseIcon } from '../icons.js';
import { useFileUrl, usePageUrl } from '../ServerFile.js';
import { PreviewFile } from './PreviewFile.js';
import { PreviewImage } from './PreviewImage.js';

/**
 * A gallery full screen, inside the app (spec/14 § Previews): ← / → and the side arrows step through it,
 * Esc or a click outside the preview closes it.
 *
 * Portalled to <body>: `.chat-main` carries `contain: layout`, which would clip a fixed overlay to the chat panel.
 */
export function PreviewViewer({ gallery }: { gallery: Gallery }): JSX.Element {
  const { previews, index, step, close } = gallery;
  const preview = previews[index]!;
  const isImage = preview.kind === 'image';
  const isPage = preview.kind === 'page';
  const page = usePageUrl(isPage ? preview.url : null);
  const served = useFileUrl(isPage ? null : preview.url);
  const { url: src, error } = isPage ? page : served;
  const { url: fileUrl } = useFileUrl(preview.file);

  const menu = useContextMenu();
  // Esc and a backdrop click close the menu first, the viewer only when no menu is up.
  const menuOpen = useRef(false);
  menuOpen.current = menu.anchor !== null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (menuOpen.current) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else return;
      // Captured on window, so nothing behind the viewer sees the key too.
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [step, close]);

  const copy = (): void => {
    copyImageToClipboard(preview.url).then(
      () => useUiStore.getState().pushOk('Copied'),
      (err: Error) => useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: err }),
    );
  };
  const menuItems: ContextMenuItem[] = [
    { id: 'copy', label: 'Copy image', icon: <CopyGlyph size={14} aria-hidden />, run: copy },
  ];
  if (fileUrl !== undefined) {
    menuItems.push({
      id: 'download',
      label: 'Download image',
      icon: <DownloadGlyph size={14} aria-hidden />,
      run: () => {
        const a = document.createElement('a');
        a.href = fileUrl;
        a.download = preview.name;
        a.click();
      },
    });
  }

  return createPortal(
    <div
      className="lightbox-backdrop"
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={preview.name}
      onClick={() => {
        if (!menuOpen.current) close();
      }}
      {...(isImage ? { onContextMenu: menu.openAt } : {})}
    >
      <span className="lightbox-name" data-testid="lightbox-name">
        {preview.name}
      </span>
      <div className="lightbox-actions" onClick={(e) => e.stopPropagation()}>
        {preview.file !== null && error === null ? (
          <a
            className="lightbox-btn"
            data-testid="lightbox-download"
            aria-label="Download"
            href={fileUrl}
            download={preview.name}
          >
            <DownloadGlyph size={20} aria-hidden />
          </a>
        ) : null}
        {isImage && error === null ? (
          <button
            type="button"
            className="lightbox-btn"
            data-testid="lightbox-copy"
            aria-label="Copy image"
            onClick={copy}
          >
            <CopyGlyph size={20} aria-hidden />
          </button>
        ) : null}
        {(isPage || preview.kind === 'document') && src !== undefined ? (
          <a
            className="lightbox-btn"
            data-testid="lightbox-open"
            aria-label="Open in a new tab"
            href={src}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink size={20} aria-hidden />
          </a>
        ) : null}
        <button
          type="button"
          className="lightbox-btn"
          data-testid="lightbox-close"
          aria-label="Close viewer"
          onClick={close}
        >
          <CloseIcon size={22} />
        </button>
      </div>
      {error !== null ? (
        <span className="lightbox-error" role="alert" data-testid="lightbox-error">
          {error}
        </span>
      ) : isImage ? (
        <PreviewImage key={preview.url} src={src} alt={preview.name} />
      ) : (
        <PreviewFile key={preview.url} preview={preview} src={src} />
      )}
      {previews.length > 1 ? (
        <div className="lightbox-steps" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="lightbox-btn lightbox-nav"
            data-testid="lightbox-prev"
            aria-label="Previous"
            disabled={index === 0}
            onClick={() => step(-1)}
          >
            <ChevronLeft size={24} aria-hidden />
          </button>
          <span className="lightbox-pos" data-testid="lightbox-pos">
            {index + 1} of {previews.length}
          </span>
          <button
            type="button"
            className="lightbox-btn lightbox-nav"
            data-testid="lightbox-next"
            aria-label="Next"
            disabled={index === previews.length - 1}
            onClick={() => step(1)}
          >
            <ChevronRight size={24} aria-hidden />
          </button>
        </div>
      ) : null}
      <ContextMenu
        anchor={menu.anchor}
        items={menuItems}
        onClose={menu.close}
        label="Image actions"
        testId="lightbox-menu"
      />
    </div>,
    document.body,
  );
}
