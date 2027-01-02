// Optimistic writes for a chat's own settings — its reminder and the
// special-thread Disable switch. Same routes and the same contract as web: the
// store flips at once, and a refused request puts the previous value back AND
// says so in an error toast. Never a silent revert, never a silent success.

import { api } from '../api/rest';
import { useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { type FailedVerb, errorCopy } from '@patch/wire';

function row(chatId: string) {
  const r = useChatStore.getState().chats[chatId];
  if (!r) throw new Error(`chat ${chatId} is not loaded`);
  return r;
}

/**
 * Whether `next` — this write's own optimistic value — is still what the store
 * shows. If a later write has replaced it, that write owns the value now and a
 * refusal of this older one must not put its `prev` back over it.
 */
function stillOurs<T>(current: T, next: T): boolean {
  return current === next;
}

function fail(what: FailedVerb, e: unknown): void {
  useUiStore.getState().pushError(errorCopy.failed(what), { detail: e as Error });
}

/** Set (text) or clear (`null`) the chat's reminder. */
export async function writeReminder(chatId: string, next: string | null): Promise<void> {
  const prev = row(chatId).reminder;
  const prevEvery = row(chatId).reminderEvery;
  useChatStore.getState().setReminder(chatId, next);
  try {
    await api.setReminder(chatId, next);
  } catch (e) {
    if (stillOurs(useChatStore.getState().chats[chatId]?.reminder, next))
      useChatStore.getState().setReminder(chatId, prev, prevEvery);
    fail(next === null ? 'clear reminder' : 'set reminder', e);
  }
}

/**
 * Re-arm a chat's loop wake with new text, same interval. Not optimistic: the
 * host echoes `chat.state` with the new wake, which is what the bar shows.
 * Returns whether the write was accepted.
 */
export async function writeLoopMessage(
  chatId: string,
  message: string,
  everyMs: number,
): Promise<boolean> {
  try {
    await api.setLoop(chatId, { message, every: Math.round(everyMs / 1000) });
    return true;
  } catch (e) {
    fail('save wake', e);
    return false;
  }
}

/**
 * Cancel the chat's pending wake — one-shot or loop alike; both are the one
 * wake slot, and `loop: null` clears it. Not optimistic: the host echoes
 * `chat.state` with no wake, which is what removes the bar. Returns whether
 * the host accepted it.
 */
export async function cancelWake(chatId: string): Promise<boolean> {
  try {
    await api.setLoop(chatId, null);
    return true;
  } catch (e) {
    fail('dismiss wake', e);
    return false;
  }
}

/** Turn a special thread off or back on (spec/06 § Disabled). */
export async function toggleDisabled(chatId: string): Promise<void> {
  const next = !row(chatId).disabled;
  useChatStore.getState().patchRow(chatId, { disabled: next });
  try {
    await api.disableChat(chatId, next);
  } catch (e) {
    if (stillOurs(useChatStore.getState().chats[chatId]?.disabled, next))
      useChatStore.getState().patchRow(chatId, { disabled: !next });
    fail('update', e);
  }
}

/**
 * Manual session rotation (spec/06 § Session rotation), same route as web's
 * `ChatHeader.clearContext`: retire the special thread's session, so its
 * next turn starts fresh. No optimistic flip — there's no boolean to show — the
 * host posts its own "New session" line into the transcript once it happens.
 */
export async function clearContext(chatId: string): Promise<void> {
  try {
    await api.rotateChat(chatId);
  } catch (e) {
    fail('clear context', e);
  }
}
