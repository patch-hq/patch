import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Keeps a scroller at the bottom as content arrives, unless the reader has scrolled up. */
export function usePinnedScroll(deps: unknown[], pin = true): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(pin);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    };
    el.addEventListener('scroll', onScroll);
    // Layout settling after mount (fonts, panes) grows the content without a scroll
    // event; a pinned feed follows it to the bottom.
    const stick = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(stick);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    pinned.current = pin;
  }, [pin]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, deps);
  return ref;
}
