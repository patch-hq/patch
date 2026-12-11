// Branching a conversation at a sent turn: Retry runs it again, Edit changes it
// (spec/04 § Branching).

import { errorCopy } from '@patch/wire';
import { getWs } from '../api/ws';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';

/**
 * The user turn Retry re-runs for `entry`: the row itself when it is a user
 * message, or the nearest user message before it when it is an assistant
 * reply. Null when there is none to resend, or `entry` is not in the timeline.
 */
export function retrySource(
  chatId: string,
  entry: { role?: string; seq: number },
): { content: string; seq: number } | null {
  const tl = useChatStore.getState().timelines[chatId] ?? [];
  const at = tl.findIndex((e) => e.seq === entry.seq && e.role === entry.role);
  if (at < 0) return null;
  const upto = entry.role === 'user' ? tl.slice(at, at + 1) : tl.slice(0, at).reverse();
  const hit = upto.find(
    (e) =>
      e.kind === 'message' &&
      e.role === 'user' &&
      (e.content ?? '').length > 0 &&
      (e.attachments ?? []).length === 0,
  );
  return hit ? { content: hit.content ?? '', seq: hit.seq } : null;
}

/**
 * Retry a turn (see {@link retrySource}) by forking the conversation at it: the
 * user text runs again on a new track off the turn before it, and everything
 * from that turn down belongs to the track being left (spec/04 § Branching).
 */
export function retryTurn(chatId: string, entry: { role?: string; seq: number }): void {
  const src = retrySource(chatId, entry);
  if (!src) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('noEarlierMessage'), { detail: 'No earlier text-only message' });
    return;
  }
  forkAt(chatId, src.seq, src.content, 'send');
}

/**
 * The user message Edit changes for `entry`: the row itself, only when it is a
 * settled text-only user message (attachments would be dropped by the fork).
 */
export function editSource(
  chatId: string,
  entry: { role?: string; seq: number },
): { content: string; seq: number } | null {
  if (entry.role !== 'user') return null;
  const tl = useChatStore.getState().timelines[chatId] ?? [];
  const hit = tl.find((e) => e.seq === entry.seq && e.kind === 'message' && e.role === 'user');
  if (!hit || (hit.content ?? '').length === 0 || (hit.attachments ?? []).length > 0) return null;
  return { content: hit.content ?? '', seq: hit.seq };
}

/**
 * Edit a sent user message: fork the conversation at it with the new text, so
 * the edit runs on a new track off the turn before it (spec/04 § Branching).
 */
export function editTurn(chatId: string, seq: number, message: string): void {
  if (message.trim().length === 0) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('textNeeded'), { detail: 'A message can’t be empty' });
    return;
  }
  forkAt(chatId, seq, message, 'edit');
}

function forkAt(chatId: string, seq: number, message: string, verb: 'send' | 'edit'): void {
  try {
    getWs().send({
      type: 'chat.fork_request',
      chatId,
      seq,
      message,
      localId: `fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    });
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed(verb), { detail: (err as Error).message });
    return;
  }
  useChatStore.setState((s) => ({
    timelines: {
      ...s.timelines,
      [chatId]: (s.timelines[chatId] ?? []).filter((e) => e.seq < seq),
    },
  }));
}
