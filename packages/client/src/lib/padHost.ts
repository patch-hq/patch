// What a surface framing a Pad's editor answers it with (spec/14 § Pads). The
// editor's link can record changes; Send becomes a chat turn, so the editor
// asks the surface, which holds the credential, to send for it.

import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../rest/request.js';

export type PadHostReply =
  /** This surface sends, and passes on the message typed to go with the changes. */
  | { type: 'pad:host'; send: true; message: true }
  | { type: 'pad:sent'; batch: string; ok: true }
  /** No `status` when the server did not answer: the editor keeps the batch and asks again. */
  | { type: 'pad:sent'; batch: string; ok: false; status?: number; error: string };

/**
 * The reply to one message from the editor of `padId`, or null when it asks
 * nothing of the surface. The caller has already made sure the message came
 * from the editor's own page, not from the design it frames.
 */
export function answerPadEditor(
  padId: string,
  message: unknown,
  send: (padId: string, batch: string, message?: string) => Promise<unknown>,
): Promise<PadHostReply> | null {
  const m = message as {
    type?: unknown;
    id?: unknown;
    batch?: unknown;
    message?: unknown;
  } | null;
  if (m?.type === 'pad:state')
    return Promise.resolve({ type: 'pad:host', send: true, message: true });
  if (m?.type !== 'pad:send' || m.id !== padId || typeof m.batch !== 'string') return null;
  const { batch, message: typed } = m;
  if (typed !== undefined && typeof typed !== 'string') return null;
  return send(padId, batch, typed).then(
    () => ({ type: 'pad:sent', batch, ok: true }),
    (err: Error) => ({
      type: 'pad:sent',
      batch,
      ok: false,
      ...(err instanceof ApiError ? { status: err.status } : {}),
      error: err.message,
    }),
  );
}

/**
 * The editor address a surface frames. The server hands out a new one every
 * twelve hours, and a frame whose address changes reloads, so the surface keeps
 * the one it opened the Pad with until the editor says it no longer works
 * (`pad:relink`); `relink` then takes the address the Pad has now.
 */
export function usePadFrameUrl(
  padId: string,
  current: string | undefined,
): { frameUrl: string | undefined; relink: () => void } {
  const [held, setHeld] = useState<{ padId: string; url: string } | null>(null);
  const [stale, setStale] = useState(false);
  const mine = held?.padId === padId ? held.url : undefined;
  useEffect(() => {
    if (current === undefined || current === mine) return;
    if (mine !== undefined && !stale) return;
    setHeld({ padId, url: current });
    setStale(false);
  }, [padId, current, mine, stale]);
  const relink = useCallback(() => setStale(true), []);
  return { frameUrl: mine, relink };
}
