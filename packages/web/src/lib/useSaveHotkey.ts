import { useEffect, useRef, type RefObject } from 'react';
import { isSubmitChord } from './submitChord.js';

/**
 * `⌘S` and `⌘↵` both save the file the editor pane is showing (spec/14 § Editor,
 * § Keyboard shortcuts).
 *
 * The listener is on `window`, not on the editor: CodeMirror does not bind `⌘S`, so the keydown
 * reaches the browser's own save-page dialogue. Nothing else in the app claims `⌘S`.
 *
 * `⌘↵` is the exception, which is what `scope` is for: it is ALSO the composer's
 * send-and-promote key, and the composer is on screen at the same time as the
 * rail. So the Enter form fires only for a keystroke that happened inside this
 * pane; a window-wide binding would silently steal every send made while the
 * editor was open.
 *
 * `enabled` gates BOTH the handler and the `preventDefault`, so the chord is
 * only ever swallowed while there is genuinely a file on screen to save —
 * outside the editor it still belongs to the browser.
 */
export function useSaveHotkey(
  enabled: boolean,
  onSave: () => void,
  scope: RefObject<HTMLElement | null>,
): void {
  // Keep the latest handler without re-binding the listener on every keystroke
  // (the handler closes over the editor's draft, which changes as you type).
  const handler = useRef(onSave);
  handler.current = onSave;
  useEffect(() => {
    if (!enabled) return;
    function onKey(e: KeyboardEvent): void {
      if (isSubmitChord(e)) {
        if (!scope.current?.contains(e.target as Node)) return;
        e.preventDefault();
        handler.current();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      handler.current();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, scope]);
}
