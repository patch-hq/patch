// Drives the real outbox in a test with a healthy host: every `chat.input` that
// reaches the socket is recorded and acked at once. The record keeps the shape
// the old delivery tracker's `submit` had — (chatId, text, localId, attachments,
// undefined, disabledTools, retryOfSeq, afterTurn) — so a test reads the turn it was sent.

import { outbox } from '@patch/client';
import { laneOf } from '@patch/outbox';
import { vi } from 'vitest';
import { getWs } from '../../src/api/ws';

export function captureSends(options: { ack?: boolean } = {}) {
  const sent =
    vi.fn<
      (
        chatId: string,
        text: string,
        localId: string,
        attachments: unknown[] | undefined,
        send: undefined,
        disabledTools: string[] | undefined,
        retryOfSeq: number | undefined,
        afterTurn: boolean | undefined,
      ) => void
    >();
  const ws = getWs();
  const original = ws.send.bind(ws);
  const socket = vi.spyOn(ws, 'send').mockImplementation((event) => {
    if (event.type !== 'chat.input') return original(event);
    sent(
      event.chatId,
      event.message,
      event.localId,
      event.attachments,
      undefined,
      event.disabledTools,
      event.retryOfSeq,
      event.afterTurn,
    );
    if (options.ack !== false) queueMicrotask(() => outbox.ack(event.chatId, event.localId));
    return undefined;
  });
  const restore = sent.mockRestore.bind(sent);
  sent.mockRestore = () => {
    socket.mockRestore();
    resetOutbox();
    restore();
  };
  return sent;
}

/** Forget everything the outbox holds: turns and changes. */
export function resetOutbox(): void {
  for (const e of outbox.list()) outbox.discard(laneOf(e), e.localId);
}
