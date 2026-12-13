// DictationPopup — the floating pill that shows a dictation whose words are
// going somewhere not on screen (spec/07 § Dictation into the composer — When
// the input is off screen; spec/14 § Dictation pop-up). Modelled on Natter's
// HUD: a dark glass pill with a waveform and the live transcript, settled words
// bright and the newest few dimmer, "Listening…" until there are words, then
// "Transcribing…" / the error. It can be dragged anywhere and remembers where
// it was dropped, as a fraction of the window, so it lands in the same relative
// spot on any window size. It is the target's stand-in: it appears only while
// the dictation's own input is not showing, and the words still end up in that
// input.

import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, RotateCcw, X } from 'lucide-react';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useLinkWait } from '../lib/useLinkWait.js';
import { openDictationTarget } from '../lib/dictationTarget.js';

const STORAGE_KEY = 'patch.dictationPopup.position';
/** How many of the newest words are shown dimmer: they may still change. */
export const DIM_WORDS = 3;
/** Distance of the default position's top edge above the window's bottom (Natter: 168). */
const DEFAULT_RISE_PX = 168;
const EDGE_PX = 8;

interface Anchor {
  /** Centre of the pill, as a fraction of the window width. */
  x: number;
  /** Top edge of the pill, as a fraction of the window height. */
  y: number;
}

function loadAnchor(): Anchor | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return null;
  const v = JSON.parse(raw) as Partial<Anchor>;
  if (typeof v.x !== 'number' || typeof v.y !== 'number') {
    throw new Error(`${STORAGE_KEY} is not a position: ${raw}`);
  }
  return { x: v.x, y: v.y };
}

/** Split a transcript into the settled words and the newest (dimmer) ones. */
export function splitLiveWords(text: string): { settled: string; fresh: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const cut = Math.max(0, words.length - DIM_WORDS);
  return { settled: words.slice(0, cut).join(' '), fresh: words.slice(cut).join(' ') };
}

function pxFor(anchor: Anchor | null, vw: number, vh: number): { x: number; y: number } {
  const half = Math.min(300, vw / 2);
  const x = anchor ? anchor.x * vw : vw / 2;
  const y = anchor ? anchor.y * vh : vh - DEFAULT_RISE_PX;
  return {
    x: Math.min(Math.max(x, half), vw - half),
    y: Math.min(Math.max(y, EDGE_PX), vh - 64),
  };
}

export function DictationPopup(): JSX.Element | null {
  const session = useDictationSessionStore((s) => s.session);
  const waiting = useLinkWait();
  const [anchor, setAnchor] = useState<Anchor | null>(() => loadAnchor());
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const textRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number; x0: number; y0: number } | null>(null);
  // A press that moved is a drag, not a click through to the chat.
  const moved = useRef(false);

  useEffect(() => {
    const onResize = (): void => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const partial = session?.partial ?? '';
  // Newest words are always in view: a transcript taller than the room scrolls
  // inside the pill, following the end.
  useEffect(() => {
    const el = textRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [partial]);

  if (!session || session.targetVisible) return null;

  const pos = pxFor(anchor, size.w, size.h);
  const { settled, fresh } = splitLiveWords(partial);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>): void {
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    moved.current = false;
    drag.current = {
      dx: e.clientX - (rect.left + rect.width / 2),
      dy: e.clientY - rect.top,
      x0: e.clientX,
      y0: e.clientY,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>): void {
    const d = drag.current;
    if (!d) return;
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 4) moved.current = true;
    if (!moved.current) return;
    setAnchor({
      x: (e.clientX - d.dx) / window.innerWidth,
      y: (e.clientY - d.dy) / window.innerHeight,
    });
  }
  function onPointerUp(): void {
    if (!drag.current) return;
    drag.current = null;
    if (!moved.current) return;
    if (anchor) localStorage.setItem(STORAGE_KEY, JSON.stringify(anchor));
  }

  const listening = session.phase === 'listening';
  const active = listening || session.phase === 'starting';
  return (
    <div
      className="dictation-popup"
      data-testid="dictation-popup"
      data-phase={session.phase}
      role="status"
      aria-live="polite"
      style={{
        left: pos.x,
        top: pos.y,
        maxHeight: Math.max(120, size.h - pos.y - EDGE_PX),
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={(e) => {
        if (moved.current || (e.target as HTMLElement).closest('button')) return;
        openDictationTarget(session.target);
      }}
    >
      <AudioLines className="dp-icon" data-live={listening} size={20} aria-hidden />
      <div className="dp-body">
        <div className="dp-text" ref={textRef} data-testid="dictation-popup-text">
          {session.phase === 'error' ? (
            <span className="dp-error">{session.error}</span>
          ) : session.phase === 'starting' ? (
            <span className="dp-quiet">Starting…</span>
          ) : session.phase === 'transcribing' && partial === '' ? (
            <span className="dp-quiet">{waiting ? 'Waiting for connection' : 'Transcribing…'}</span>
          ) : partial === '' ? (
            <span className="dp-quiet">Listening…</span>
          ) : (
            <>
              {settled}
              {settled && fresh ? ' ' : ''}
              <span className="dp-fresh">{fresh}</span>
            </>
          )}
        </div>
        <div className="dp-target">Into {session.target.label}</div>
      </div>
      <div className="dp-actions">
        {session.phase === 'error' && session.controls.retry ? (
          <button
            type="button"
            className="dp-btn"
            aria-label="Try reading it again"
            title="Try reading it again"
            onClick={() => session.controls.retry?.()}
          >
            <RotateCcw size={15} />
          </button>
        ) : null}
        {active ? (
          <button
            type="button"
            className="dp-btn"
            aria-label="Keep what was said"
            title="Keep what was said"
            onClick={() => session.controls.stop()}
          >
            <Check size={16} />
          </button>
        ) : null}
        {session.phase !== 'transcribing' ? (
          <button
            type="button"
            className="dp-btn"
            aria-label="Discard"
            title="Discard"
            onClick={() => session.controls.cancel()}
          >
            <X size={16} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
