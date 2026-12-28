import { useCallback, useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/** A box that scrolls once its content outgrows it, and says so while there is more below: a fade and a down arrow. */
export function ScrollBox({
  className,
  label,
  testid,
  children,
}: {
  className: string;
  label: string;
  testid?: string;
  children: ReactNode;
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [more, setMore] = useState(false);
  const measure = useCallback((): void => {
    const el = box.current!;
    setScrolls(el.scrollHeight > el.clientHeight + 1);
    setMore(el.scrollHeight - el.clientHeight - el.scrollTop > 1);
  }, []);
  useLayoutEffect(() => {
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box.current!);
    seen.observe(box.current!.firstElementChild!);
    return () => seen.disconnect();
  }, [measure]);
  return (
    <div className={`scroll-box ${className}`} data-more={more || undefined}>
      <div
        ref={box}
        className="scroll-box-view"
        data-testid={testid}
        onScroll={measure}
        {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': label } : {})}
      >
        <div>{children}</div>
      </div>
      {more ? (
        <button
          type="button"
          className="scroll-box-more"
          aria-label={`Scroll ${label.toLowerCase()}`}
          onClick={() =>
            box.current!.scrollBy({ top: box.current!.clientHeight * 0.8, behavior: 'smooth' })
          }
        >
          <ChevronDown size={16} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
