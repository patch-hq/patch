// What a surface framing a Pad's editor answers it with (spec/14 § Pads). The
// editor's link can record changes; Send becomes a chat turn, so the editor
// asks the surface, which holds the credential, to send for it.

import { ApiError } from '../rest/request.js';

export type PadHostReply =
  | { type: 'pad:host'; send: true }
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
  send: (padId: string, batch: string) => Promise<unknown>,
): Promise<PadHostReply> | null {
  const m = message as { type?: unknown; id?: unknown; batch?: unknown } | null;
  if (m?.type === 'pad:state') return Promise.resolve({ type: 'pad:host', send: true });
  if (m?.type !== 'pad:send' || m.id !== padId || typeof m.batch !== 'string') return null;
  const batch = m.batch;
  return send(padId, batch).then(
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
