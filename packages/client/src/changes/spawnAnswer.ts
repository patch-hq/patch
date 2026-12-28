import type { WireEvent } from '@patch/wire';
import { outbox } from '../delivery/outbox.js';
import { ApiError } from '../rest/request.js';

/** The codes a host answers a spawn with when it will not make the chat. */
const SPAWN_REFUSALS: ReadonlySet<string> = new Set([
  'no_model_catalogue',
  'chat_not_found',
  'account_not_found',
]);

interface Waiter {
  done(): void;
  fail(e: Error): void;
}
const waiting = new Map<string, Waiter>();

/**
 * Waits for the host's own word on a new chat the server is holding for it: `chat.spawned` when it made it, a refusal
 * when it will not. The spawn change is the person's, so its outcome is that word: refused, it is not sent, with its
 * first message kept behind it.
 */
export function awaitSpawnAnswer(chatId: string, signal: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    waiting.set(chatId, { done, fail });
    signal.addEventListener(
      'abort',
      () => {
        waiting.delete(chatId);
        fail(signal.reason);
      },
      { once: true },
    );
  });
}

/** A frame from the host: it settles the spawn it names, if one waits. */
export function observeSpawnAnswer(event: WireEvent): void {
  if (event.type === 'chat.spawned') {
    const waiter = waiting.get(event.chatId);
    if (!waiter) return;
    waiting.delete(event.chatId);
    waiter.done();
  } else if (event.type === 'chat.error' && typeof event.chatId === 'string') {
    if (!SPAWN_REFUSALS.has(event.error.code)) return;
    const waiter = waiting.get(event.chatId);
    if (!waiter) return;
    waiting.delete(event.chatId);
    waiter.fail(
      new ApiError(400, event.error.message, {
        error: event.error.code,
        message: event.error.message,
      }),
    );
  }
}

/** How a new chat's spawn ended, from the outbox's own word: sent, or not sent with the reason. */
export type SpawnOutcome = { ok: true } | { ok: false; message: string; detail: string | null };

const spawnIn = (chatId: string) =>
  outbox.inLane(chatId).find((e) => e.kind === 'change' && e.name === 'chat.spawn');

/** Resolves when the chat's spawn change has left the outbox (sent), failed (not sent), or was never there. */
export function spawnOutcome(chatId: string): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    const read = (): boolean => {
      const entry = spawnIn(chatId);
      if (entry === undefined) {
        resolve({ ok: true });
        return true;
      }
      if (entry.failure !== undefined) {
        resolve({
          ok: false,
          message: entry.failure.message,
          detail: entry.failure.detail ?? null,
        });
        return true;
      }
      return false;
    };
    if (read()) return;
    const off = outbox.subscribe(() => {
      if (read()) off();
    });
  });
}
