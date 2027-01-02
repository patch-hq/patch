// The open card's keys (spec/14 § Decision cards → Keys): ⇧← / ⇧→ step, ← / → walk the answers, a number presses
// one, Esc folds. They work with the card focused, or with nothing focused while it is the only open card on screen.

import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { useEffect, useRef } from 'react';

const isField = (t: EventTarget | null): boolean =>
  t instanceof HTMLTextAreaElement ||
  t instanceof HTMLInputElement ||
  (t instanceof HTMLElement && t.isContentEditable);

const arrow = (key: string): boolean => key === 'ArrowLeft' || key === 'ArrowRight';

export function useDecisionKeys(
  card: RefObject<HTMLElement | null>,
  { step, fold, windowKeys = true }: { step(by: -1 | 1): void; fold(): void; windowKeys?: boolean },
): { onKeyDown(e: ReactKeyboardEvent): void } {
  /** True when the key was the card's. */
  const use = (e: KeyboardEvent | ReactKeyboardEvent): boolean => {
    const native = 'nativeEvent' in e ? e.nativeEvent : e;
    if (e.metaKey || e.ctrlKey || e.altKey || native.isComposing) return false;
    const { key, shiftKey } = e;
    if (shiftKey) {
      if (!arrow(key)) return false;
      step(key === 'ArrowLeft' ? -1 : 1);
      return true;
    }
    const answers = Array.from(
      card.current?.querySelectorAll<HTMLButtonElement>('[data-answer]:not(:disabled)') ?? [],
    );
    if (arrow(key)) {
      const at = answers.indexOf(document.activeElement as HTMLButtonElement);
      const to =
        at === -1
          ? key === 'ArrowRight'
            ? 0
            : answers.length - 1
          : at + (key === 'ArrowRight' ? 1 : -1);
      answers[Math.min(answers.length - 1, Math.max(0, to))]?.focus();
      return answers.length > 0;
    }
    if (key === 'Escape') {
      fold();
      return true;
    }
    const numbered = /^[1-9]$/.test(key)
      ? card.current?.querySelector<HTMLButtonElement>(`[data-key="${key}"]:not(:disabled)`)
      : null;
    if (!numbered) return false;
    numbered.click();
    return true;
  };

  const latest = useRef(use);
  latest.current = use;
  useEffect(() => {
    // A request is answered only from its own focused card, never by a key that found nothing else to do.
    if (!windowKeys) return;
    const onWindowKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.target !== document.body || e.repeat) return;
      if (document.querySelectorAll('.dc-card').length !== 1) return;
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      card.current?.focus();
      if (latest.current(e)) e.preventDefault();
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, [card, windowKeys]);

  return {
    onKeyDown(e) {
      // Menus and dialogs drawn from the card bubble their keys through it: they are not the card's.
      if (!e.currentTarget.contains(e.target as Node) || isField(e.target)) return;
      // A held key is one press: a repeat would answer the card that took the first one's place.
      if (e.repeat && !arrow(e.key)) {
        e.preventDefault();
        return;
      }
      // Enter on a button presses that button.
      if (e.key === 'Enter') return;
      if (use(e)) e.preventDefault();
    },
  };
}
