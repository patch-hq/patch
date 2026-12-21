import { useEffect, useRef, useState } from 'react';
import type { Connection } from '../connection/index.js';

const WATCH_RENEW_MS = 5_000;

export interface ViewerViewport {
  width: number;
  height: number;
  scale: number;
}

/**
 * Keep one view of a chat's tab open on the host while `enabled`. A
 * `viewport` makes it the large view: the host lays the page out at that
 * size and pixel ratio. Each mounted view has its own id, so a preview on one
 * screen never undoes the size of a large view on another.
 */
export function useBrowserWatch(
  connection: () => Connection | null,
  chatId: string,
  enabled: boolean,
  tabId: string | undefined,
  viewport: ViewerViewport | null,
): void {
  const [viewerId] = useState(() => `v-${Math.random().toString(36).slice(2, 10)}`);
  const vp = useRef(viewport);
  vp.current = viewport;
  const send = (watch: boolean): void =>
    connection()?.safeSend({
      type: 'patch.browser_view.watch',
      chatId,
      ...(tabId ? { tabId } : {}),
      watch,
      viewerId,
      ...(watch && vp.current ? { viewport: vp.current } : {}),
    });
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!enabled) return;
    sendRef.current(true);
    const renew = setInterval(() => sendRef.current(true), WATCH_RENEW_MS);
    return () => {
      clearInterval(renew);
      sendRef.current(false);
    };
  }, [enabled, chatId, tabId]);
  // A new size is told at once, not at the next renewal.
  const key = viewport ? `${viewport.width}x${viewport.height}@${viewport.scale}` : '';
  useEffect(() => {
    if (enabled && key !== '') sendRef.current(true);
  }, [enabled, key]);
}
