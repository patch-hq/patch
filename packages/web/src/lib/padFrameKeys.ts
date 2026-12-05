// Keys pressed inside a Pad's frame never reach the app's window listener —
// the frame is its own document — so the dictate chord was dead the moment the
// Pad had focus. The frame reports its ⌘/Ctrl chords (`pad:key`); this decides
// what the chord means (spec/14 § Keyboard shortcuts):
//   - the dictate chord, with a note box open in the frame: dictate into that
//     note (the frame is told to toggle its mic), exactly as its mic button;
//   - the dictate chord otherwise: replayed on the window, so it does what it
//     does anywhere else in the app;
//   - anything else: ignored, the frame's own shortcuts are its business.

import { matchesChord } from './dictateChord.js';
import { useUiStore } from '../stores/uiStore.js';

export interface FrameKey {
  phase?: 'down' | 'up';
  code?: string;
  key?: string;
  /** A note box in the frame has focus or a dictation. */
  note?: boolean;
  meta?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** The code of the chord key replayed on the window, so its release is replayed too. */
let replayed: string | null = null;

export function forwardFrameKey(d: FrameKey, post: (m: unknown) => void): void {
  const init: KeyboardEventInit = {
    key: d.key ?? '',
    code: d.code ?? '',
    metaKey: d.meta === true,
    ctrlKey: d.ctrl === true,
    altKey: d.alt === true,
    shiftKey: d.shift === true,
    bubbles: true,
    cancelable: true,
  };
  if (d.phase === 'down') {
    const down = new KeyboardEvent('keydown', init);
    if (!matchesChord(down, useUiStore.getState().dictateChord)) return;
    if (d.note) {
      post({ type: 'pad:dictate-toggle' });
      return;
    }
    replayed = d.code ?? '';
    window.dispatchEvent(down);
    return;
  }
  if (d.phase === 'up' && replayed !== null) {
    // macOS drops the keyup of a character key while ⌘ is held, so the
    // modifier's release ends the chord too (the same rule as lib/shortcuts).
    const modUp = d.key === 'Meta' || d.key === 'Control';
    if (d.code !== replayed && !modUp) return;
    replayed = null;
    window.dispatchEvent(new KeyboardEvent('keyup', init));
  }
}
