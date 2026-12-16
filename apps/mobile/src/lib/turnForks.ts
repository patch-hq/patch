// A sent turn: Retry runs it again where it is, on the same track; only Edit branches the
// conversation (spec/04 § Branching).

import { errorCopy } from '@patch/wire';
import { getWs } from '../api/ws';
import { useChatStore } from '../stores/chatStore';
import { useUiStore } from '../stores/uiStore';
import { loggedOf } from '@patch/wire/rows';
import { sendMessage } from './outbox';

/**
 * The user turn Retry re-runs for `entry`: the row itself, when it is a text-only user message
 * (attachments would be dropped by the re-send). Null when there is none to resend.
 */
export function retrySource(
  chatId: string,
  entry: { role?: string; seq: number },
): { content: string; seq: number } | null {
  if (entry.role !== 'user') return null;
  const hit = loggedOf(useChatStore.getState().timelines[chatId] ?? []).find(
    (e) => e.seq === entry.seq && e.kind === 'message' && e.role === 'user',
  );
  return hit && (hit.content ?? '').length > 0 && (hit.attachments ?? []).length === 0
    ? { content: hit.content ?? '', seq: hit.seq }
    : null;
}

/**
 * Retry a failed turn (see {@link retrySource}) on the track it is on: the host continues it if the
 * agent took the message and sends it if it never did, folded into the same bubble (spec/12).
 */
export function retryTurn(chatId: string, entry: { role?: string; seq: number }): void {
  const src = retrySource(chatId, entry);
  if (!src) {
    useUiStore
      .getState()
      .pushError(errorCopy.title('noEarlierMessage'), { detail: 'No text-only message to retry' });
    return;
  }
  void sendMessage(chatId, src.content, [], { retryOfSeq: src.seq });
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
  const tl = loggedOf(useChatStore.getState().timelines[chatId] ?? []);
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
  forkAt(chatId, seq, message);
}

function forkAt(chatId: string, seq: number, message: string): void {
  try {
    getWs().send({
      type: 'chat.fork_request',
      chatId,
      seq,
      message,
      localId: `fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    });
  } catch (err) {
    useUiStore.getState().pushError(errorCopy.failed('edit'), { detail: err as Error });
    return;
  }
  useChatStore.setState((s) => ({
    timelines: {
      ...s.timelines,
      [chatId]: (s.timelines[chatId] ?? []).filter((e) => e.seq === undefined || e.seq < seq),
    },
  }));
}
