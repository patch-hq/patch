// One copy button's behaviour for everything in onboarding (spec/05 § Design
// principles): it always answers. `copied` on success; `failed` when the browser
// has no clipboard (plain http on a LAN address) or refuses it, in which case the
// text is selected so it can be copied by hand.

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export type CopyState = 'idle' | 'copied' | 'failed';

/** Shown next to a copy button that could not copy. */
export const COPY_FAILED = 'Couldn’t copy — select the text';

/** Write to the clipboard, or say why not. Never silent. */
export async function writeClipboard(text: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    throw new Error('this page has no clipboard access');
  }
  await navigator.clipboard.writeText(text);
}

/** Select everything inside an element, so a failed copy leaves the text ready to copy by hand. */
export function selectText(el: HTMLElement | null): void {
  if (!el) return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * `copy()` writes `text`; `state` is what to show. The state returns to `idle`
 * after `resetMs` (not on failure: the note stays until the next try). Pass
 * `textRef` to have the text selected when copying fails.
 */
export function useCopy(
  text: string,
  textRef?: RefObject<HTMLElement | null>,
  resetMs = 2000,
): { state: CopyState; copy: () => void } {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  // A new text (a re-minted code) starts clean.
  useEffect(() => setState('idle'), [text]);
  const copy = useCallback((): void => {
    if (timer.current) clearTimeout(timer.current);
    writeClipboard(text).then(
      () => {
        setState('copied');
        timer.current = setTimeout(() => setState('idle'), resetMs);
      },
      () => {
        setState('failed');
        selectText(textRef?.current ?? null);
      },
    );
  }, [text, textRef, resetMs]);
  return { state, copy };
}
