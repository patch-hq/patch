import { useEffect, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Copy as CopyGlyph,
  Download as DownloadGlyph,
} from 'lucide-react';
import { CloseIcon } from './icons.js';
import { copyImageToClipboard } from '../lib/copyImage.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from './ContextMenu.js';
import { useUiStore } from '../stores/uiStore.js';
import { errorCopy } from '@patch/wire';
import { FileError, useFileUrl } from './ServerFile.js';

// Full-screen, zoomable image viewer rendered INSIDE the app (spec/14 §
// Composer — "in-app zoomable viewer, never navigate away"). Click/scroll to
// zoom (once zoomed, scroll pans and pinch zooms), drag to pan when zoomed, Esc or a backdrop click to close.
//
// Portalled to <body>: `.chat-main` carries `contain: layout`, which makes it
// the containing block for `position: fixed` descendants, so an in-tree overlay
// is clipped to the chat panel instead of covering the window (the user,
// `patch/todo.md` — "viewing the image should be full screen. currently its
// trapped in the window").
/** `image.<ext>` from a media type or data: URI; anything else is `image.png`. */
export function imageDownloadName(typeOrUrl: string): string {
  const m = /^(?:data:)?image\/([a-z0-9.+-]+)/i.exec(typeOrUrl);
  const sub = m?.[1]?.toLowerCase() ?? 'png';
  return `image.${sub === 'jpeg' ? 'jpg' : sub === 'svg+xml' ? 'svg' : sub}`;
}

/** Several images viewed as one set: ← / → and the side arrows step through them. */
export interface LightboxGallery {
  index: number;
  count: number;
  onStep(delta: -1 | 1): void;
}

export function ImageLightbox({
  url,
  alt,
  downloadName,
  onClose,
  gallery,
}: {
  url: string;
  alt: string;
  /** File name offered by the download action; derived from the URL's type when omitted. */
  downloadName?: string | undefined;
  onClose(): void;
  gallery?: LightboxGallery | undefined;
}): JSX.Element {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  // A drag that ends over the image fires a click; that click must not toggle zoom.
  const dragged = useRef(false);

  const scaleRef = useRef(1);
  scaleRef.current = scale;
  const backdrop = useRef<HTMLDivElement>(null);

  // Native, non-passive listener so preventDefault works (React's onWheel is passive).
  // Scrolling a fitted image zooms it; once zoomed, a scroll pans (trackpad
  // two-finger scroll) and only pinch / ctrl+scroll changes the zoom.
  useEffect(() => {
    const el = backdrop.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      if (scaleRef.current > 1 && !e.ctrlKey) {
        setOffset((o) => ({ x: o.x - e.deltaX, y: o.y - e.deltaY }));
        return;
      }
      setScale((s) => {
        const next = clampScale(s - e.deltaY * 0.002 * s);
        if (next === 1) setOffset({ x: 0, y: 0 });
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const menu = useContextMenu();
  const { url: src, error: linkError } = useFileUrl(url);
  // Esc and a backdrop click close the menu first, the viewer only when no menu is up.
  const menuOpen = useRef(false);
  menuOpen.current = menu.anchor !== null;

  const galleryRef = useRef(gallery);
  galleryRef.current = gallery;
  // A new image starts fitted, not at the last one's zoom.
  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const g = galleryRef.current;
      if (g && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !menuOpen.current) {
        // Captured on window, so nothing behind the viewer sees the arrow too.
        e.stopPropagation();
        e.preventDefault();
        const delta = e.key === 'ArrowLeft' ? -1 : 1;
        const next = g.index + delta;
        if (next >= 0 && next < g.count) g.onStep(delta);
        return;
      }
      if (e.key === 'Escape') {
        if (menuOpen.current) return; // the menu's own Esc handler closes it
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const copy = (): void => {
    copyImageToClipboard(url).then(
      () => useUiStore.getState().pushOk('Copied'),
      (err: Error) => useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: err }),
    );
  };
  const menuItems: ContextMenuItem[] = [
    { id: 'copy', label: 'Copy image', icon: <CopyGlyph size={14} aria-hidden />, run: copy },
  ];
  if (src !== undefined) {
    menuItems.push({
      id: 'download',
      label: 'Download image',
      icon: <DownloadGlyph size={14} aria-hidden />,
      run: () => {
        const a = document.createElement('a');
        a.href = src;
        a.download = downloadName ?? imageDownloadName(url);
        a.click();
      },
    });
  }

  function clampScale(s: number): number {
    return Math.min(8, Math.max(1, s));
  }
  function reset(): void {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }

  return createPortal(
    <div
      ref={backdrop}
      className="lightbox-backdrop"
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClick={() => {
        if (!menuOpen.current) onClose();
      }}
      onContextMenu={menu.openAt}
    >
      <button
        type="button"
        className="lightbox-close"
        data-testid="lightbox-close"
        aria-label="Close image viewer"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <CloseIcon size={22} />
      </button>
      <button
        type="button"
        className="lightbox-close lightbox-copy"
        data-testid="lightbox-copy"
        aria-label="Copy image"
        onClick={(e) => {
          e.stopPropagation();
          copy();
        }}
      >
        <CopyGlyph size={20} aria-hidden />
      </button>
      <a
        className="lightbox-close lightbox-download"
        data-testid="lightbox-download"
        aria-label="Download original image"
        href={src}
        download={downloadName ?? imageDownloadName(url)}
        onClick={(e) => e.stopPropagation()}
      >
        <DownloadGlyph size={20} aria-hidden />
      </a>
      {gallery ? (
        <>
          <button
            type="button"
            className="lightbox-nav prev"
            data-testid="lightbox-prev"
            aria-label="Previous image"
            disabled={gallery.index === 0}
            onClick={(e) => {
              e.stopPropagation();
              gallery.onStep(-1);
            }}
          >
            <ChevronLeft size={24} aria-hidden />
          </button>
          <button
            type="button"
            className="lightbox-nav next"
            data-testid="lightbox-next"
            aria-label="Next image"
            disabled={gallery.index >= gallery.count - 1}
            onClick={(e) => {
              e.stopPropagation();
              gallery.onStep(1);
            }}
          >
            <ChevronRight size={24} aria-hidden />
          </button>
          <span className="lightbox-pos" data-testid="lightbox-pos">
            {gallery.index + 1} of {gallery.count}
          </span>
        </>
      ) : null}
      <FileError error={linkError} />
      <img
        className="lightbox-img"
        src={src}
        alt={alt}
        draggable={false}
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          cursor: scale > 1 ? 'grab' : 'zoom-in',
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          // Click toggles between fit and 2.5× zoom.
          if (scale > 1) reset();
          else setScale(2.5);
        }}
        onPointerDown={(e) => {
          if (scale <= 1) return;
          e.stopPropagation();
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          dragged.current = false;
          drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          if (Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.y) > 3)
            dragged.current = true;
          setOffset({
            x: drag.current.ox + (e.clientX - drag.current.x),
            y: drag.current.oy + (e.clientY - drag.current.y),
          });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      />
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
