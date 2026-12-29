import { useEffect, useRef, useState, type JSX } from 'react';
import { useHeldApproval } from '@patch/client';

/**
 * Goes after the last of what an approval's card says, and of each part of it that scrolls: the approval waits until
 * this has been on screen, inside everything it scrolls in.
 */
export function EndMark(): JSX.Element {
  const mark = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useHeldApproval(!seen);
  useEffect(() => {
    const watch = new IntersectionObserver((changes) => {
      if (changes.some((c) => c.isIntersecting)) setSeen(true);
    });
    watch.observe(mark.current!);
    return () => watch.disconnect();
  }, []);
  return <span ref={mark} className="card-end" data-testid="card-end" aria-hidden />;
}
