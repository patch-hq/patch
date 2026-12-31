import { useEffect, useRef, useState, type JSX } from 'react';

const FITTED = { scale: 1, x: 0, y: 0 };
const clampScale = (s: number): number => Math.min(8, Math.max(1, s));

/** A picture fitted to the viewer: click or scroll to zoom, drag or scroll to pan once zoomed. */
export function PreviewImage({ src, alt }: { src: string | undefined; alt: string }): JSX.Element {
  const [{ scale, x, y }, setView] = useState(FITTED);
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  // A drag that ends over the image fires a click; that click must not toggle zoom.
  const dragged = useRef(false);
  const stage = useRef<HTMLDivElement>(null);

  // Native, non-passive listener so preventDefault works (React's onWheel is passive).
  // Scrolling a fitted image zooms it; once zoomed, a scroll pans (trackpad
  // two-finger scroll) and only pinch / ctrl+scroll changes the zoom.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      setView((v) => {
        if (v.scale > 1 && !e.ctrlKey) return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY };
        const next = clampScale(v.scale - e.deltaY * 0.002 * v.scale);
        return next === 1 ? FITTED : { ...v, scale: next };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div ref={stage} className="lightbox-stage">
      {failed ? (
        <span className="lightbox-error" role="alert" data-testid="lightbox-error">
          This picture could not be loaded.
        </span>
      ) : (
        <img
          className="lightbox-img"
          src={src}
          alt={alt}
          draggable={false}
          style={{
            transform: `translate(${x}px, ${y}px) scale(${scale})`,
            cursor: scale > 1 ? 'grab' : 'zoom-in',
          }}
          onError={() => setFailed(true)}
          onClick={(e) => {
            e.stopPropagation();
            if (dragged.current) {
              dragged.current = false;
              return;
            }
            setView((v) => (v.scale > 1 ? FITTED : { ...v, scale: 2.5 }));
          }}
          onPointerDown={(e) => {
            if (scale <= 1) return;
            e.stopPropagation();
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            dragged.current = false;
            drag.current = { x: e.clientX, y: e.clientY, ox: x, oy: y };
          }}
          onPointerMove={(e) => {
            const from = drag.current;
            if (!from) return;
            const dx = e.clientX - from.x;
            const dy = e.clientY - from.y;
            if (Math.hypot(dx, dy) > 3) dragged.current = true;
            setView((v) => ({ ...v, x: from.ox + dx, y: from.oy + dy }));
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
        />
      )}
    </div>
  );
}
