import React from 'react';
import type { ScrollViewInstance } from 'react-native';

/**
 * Keep a scroll view on its newest line. The scroll runs on the next frame,
 * not inside `onContentSizeChange`: on the New Architecture that callback can
 * run before the grown content is laid out natively, so scrolling at once
 * stops one line short and the newest words stay hidden. Calls within one
 * frame are folded into one scroll.
 */
export function useFollowEnd(ref: React.RefObject<ScrollViewInstance | null>): () => void {
  const frame = React.useRef<number | null>(null);
  React.useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  return React.useCallback(() => {
    ref.current?.scrollToEnd({ animated: false });
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      ref.current?.scrollToEnd({ animated: false });
    });
  }, [ref]);
}
