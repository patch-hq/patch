// The pre-send hook check (spec/20-hooks.md § On the user's message) for a turn
// the outbox is holding: allowed, it is released to send in its place in the
// chat's order; blocked, the caller decides what becomes of it.

import { errorCopy } from '@patch/wire';
import type { HookRunResult } from '@patch/wire/hooks';
import { outbox, usePresenceStore, useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import './outbox'; // registers the phone's delivery platform
import { adviseNotes, checkHooks } from './hookCheck';

/** The check runs on the server, so it waits for the link rather than failing for want of one. */
const linkUp = (): Promise<void> =>
  new Promise((resolve) => {
    if (usePresenceStore.getState().connection === 'connected') return resolve();
    const stop = usePresenceStore.subscribe((s) => {
      if (s.connection !== 'connected') return;
      stop();
      resolve();
    });
  });

export async function checkHeld(
  chatId: string,
  localId: string,
  onBlocked: (results: HookRunResult[]) => void,
): Promise<void> {
  const entry = outbox.turn(chatId, localId);
  if (!entry) return;
  await linkUp();
  const res = await checkHooks(
    chatId,
    entry.text,
    entry.files.map((f) => ({ ...f, uri: f.source })),
  );
  // Withdrawn from the transcript while the check ran.
  if (outbox.get(chatId, localId) === undefined) return;
  if (res.decision === 'block') {
    onBlocked(res.results);
    return;
  }
  const notes = adviseNotes(res.results);
  if (notes.length > 0)
    useChatStore.getState().patchLocalMessage(chatId, localId, { hookAdvise: notes });
  outbox.release(chatId, localId);
}

/**
 * Start the outbox. A turn that was held when the app died has lost its verdict
 * and is checked again; a blocked one stays in the transcript, files and all,
 * until the user sends it anyway or discards it.
 */
export async function resumeOutbox(): Promise<void> {
  await outbox.resume();
  for (const entry of outbox.turns().filter((e) => e.held && !e.failure)) {
    void checkHeld(entry.chatId, entry.localId, (results) => {
      const analysis = results.find((r) => r.decision === 'block')?.analysis ?? 'A hook blocked it';
      outbox.block(entry.chatId, entry.localId, analysis);
      useUiStore.getState().pushError(errorCopy.title('messageBlocked'), { detail: analysis });
    });
  }
}
