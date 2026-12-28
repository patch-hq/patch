import { outbox } from '../delivery/outbox.js';

/** How a new chat's spawn ended, from the outbox's own word: sent, not sent with the reason, or discarded by the person. */
export type SpawnOutcome =
  | { ok: true }
  | { ok: false; discarded: true }
  | { ok: false; discarded?: false; localId: string; message: string; detail: string | null };

const spawnIn = (chatId: string) =>
  outbox.inLane(chatId).find((e) => e.kind === 'change' && e.name === 'chat.spawn');

/** Resolves when the chat's spawn change was sent (the server holds or has the chat), failed, or was discarded. */
export function spawnOutcome(chatId: string): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    const entry = spawnIn(chatId);
    if (entry === undefined) {
      resolve({ ok: true });
      return;
    }
    if (entry.failure !== undefined) {
      resolve({
        ok: false,
        localId: entry.localId,
        message: entry.failure.message,
        detail: entry.failure.detail ?? null,
      });
      return;
    }
    const off = outbox.subscribe((change) => {
      if (change.type === 'failed' && change.entry.localId === entry.localId) {
        off();
        const { failure } = change.entry;
        resolve({
          ok: false,
          localId: entry.localId,
          message: failure!.message,
          detail: failure!.detail ?? null,
        });
      } else if (
        change.type === 'remove' &&
        change.lane === chatId &&
        change.localId === entry.localId
      ) {
        off();
        resolve(change.delivered ? { ok: true } : { ok: false, discarded: true });
      }
    });
  });
}
