import { useLayoutEffect, useState } from 'react';

/**
 * True while any of the sidebar's scrolling bands (`.sb-scroll`,
 * `.sb-lifecycle`) overflows, i.e. is drawing a scrollbar. Re-measured when a
 * band or its content changes size or children.
 */
export function useBandsScrolling(asideRef: { current: HTMLElement | null }): boolean {
  const [scrolling, setScrolling] = useState(false);
  useLayoutEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const measure = (): void => {
      const bands = aside.querySelectorAll<HTMLElement>('.sb-scroll, .sb-lifecycle');
      setScrolling(Array.from(bands).some((b) => b.scrollHeight > b.clientHeight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    const mo = new MutationObserver(() => {
      ro.disconnect();
      aside.querySelectorAll('.sb-scroll, .sb-lifecycle').forEach((b) => {
        ro.observe(b);
        Array.from(b.children).forEach((c) => ro.observe(c));
      });
      measure();
    });
    mo.observe(aside, { childList: true, subtree: true });
    mo.takeRecords();
    aside.querySelectorAll('.sb-scroll, .sb-lifecycle').forEach((b) => {
      ro.observe(b);
      Array.from(b.children).forEach((c) => ro.observe(c));
    });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [asideRef]);
  return scrolling;
}
