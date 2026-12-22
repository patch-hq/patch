import type { JSX } from 'react';
import { useEffect, useRef } from 'react';

// Playback position per file (its address, not the link to it): leaving a chat unmounts the player, and coming back resumes from here.
const videoPositions = new Map<string, number>();

export function ChatVideo({ url, file }: { url: string; file: string }): JSX.Element {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const saved = videoPositions.get(file);
    if (saved !== undefined && saved > 0) {
      const restore = (): void => {
        el.currentTime = saved;
      };
      if (el.readyState >= 1) restore();
      else el.addEventListener('loadedmetadata', restore, { once: true });
    }
    return () => {
      el.pause();
      videoPositions.set(file, el.currentTime);
    };
  }, [url, file]);
  return (
    <video
      ref={ref}
      className="view-file-video"
      data-testid="view-file-video"
      src={url}
      controls
      playsInline
      preload="metadata"
    />
  );
}
