// Owns what happens when a permission or question is asked, answered or runs down its clock.

import type { Connection } from '@patch/client';
import type { WireEvent } from '@patch/wire';
import { lateAnswerMessage } from '../lib/lateAnswer.js';
import { sendMessage } from '../lib/outbox.js';
import { permissionDeliveryTracker } from '../lib/permissionDeliveryTracker.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore, type PendingDiff } from '../stores/uiStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';

type PermissionRequest = Extract<WireEvent, { type: 'chat.permission_request' }>;

/** A file-edit request, as the diff the editor shows beside it. */
function pendingDiff(event: PermissionRequest): PendingDiff | null {
  const tool = event.request.tool;
  const args = event.request.args;
  if (typeof args !== 'object' || args === null) return null;
  const a = args as Record<string, unknown>;
  const text = (key: string): string => (typeof a[key] === 'string' ? (a[key] as string) : '');
  const at = (path: string, original: string, modified: string): PendingDiff => ({
    requestId: event.requestId,
    chatId: event.chatId,
    tool: tool as PendingDiff['tool'],
    filePath: path,
    original,
    modified,
  });
  if (tool === 'Edit' && typeof a['file_path'] === 'string')
    return at(a['file_path'], text('old_string'), text('new_string'));
  if (tool === 'Write' && typeof a['file_path'] === 'string')
    return at(a['file_path'], '', text('content'));
  if (tool === 'NotebookEdit' && typeof a['notebook_path'] === 'string')
    return at(a['notebook_path'], text('old_source'), text('new_source'));
  return null;
}

/** A question asked while a voice note or call is on that chat shows the voice banner: only that chat, and never AskUserQuestion, which is answered by picking an option. */
export function observePermissionRequest(event: PermissionRequest): void {
  const voice = useVoiceStore.getState();
  const sessionChatId = voice.call?.chatId ?? voice.note?.chatId ?? null;
  if (sessionChatId === event.chatId && event.request.tool !== 'AskUserQuestion') {
    voice.setPermission({
      requestId: event.requestId,
      chatId: event.chatId,
      summary: event.request.description ?? `Approve ${event.request.tool}?`,
    });
  }
  const diff = pendingDiff(event);
  if (diff) useUiStore.getState().setPendingDiff(diff);
}

/** The banner clears once the chat leaves the awaiting-permission state, e.g. a spoken yes was parsed host-side. */
export function observeChatState(event: Extract<WireEvent, { type: 'chat.state' }>): void {
  const pending = useVoiceStore.getState().permission;
  if (
    pending?.chatId === event.chatId &&
    event.chatStatus !== undefined &&
    event.chatStatus.state !== 'waiting_for_user'
  )
    useVoiceStore.getState().setPermission(null);
}

export function registerPermissionEvents(conn: Connection): void {
  // The host echoes a response to surfaces when it resolves a request, notably for a spoken yes/no. Both
  // handlers edit the already-committed timeline, but the request that made the card may still be in the batch window.
  conn.own('chat.permission_response', (event) => {
    if (typeof event.chatId !== 'string') return;
    permissionDeliveryTracker.ack(event.requestId);
    const decision: 'approve' | 'deny' =
      event.decision === 'deny' || event.approve === false ? 'deny' : 'approve';
    conn.flush();
    // An answer sent after the question had expired resolved optimistically and was then denied by the host: deliver it as an ordinary message.
    if (decision === 'deny') {
      const card = useChatStore
        .getState()
        .timelines[
          event.chatId
        ]?.find((e) => e.kind === 'permission' && e.requestId === event.requestId);
      const late = card ? lateAnswerMessage(card) : null;
      if (late !== null) void sendMessage(event.chatId, late, []);
    }
    useChatStore
      .getState()
      .resolvePermission(event.chatId, event.requestId, decision, event.answers);
    if (useVoiceStore.getState().permission?.requestId === event.requestId)
      useVoiceStore.getState().setPermission(null);
  });

  // The host reset a still-outstanding question's deadline because a focus change named, or stopped naming, its chat.
  conn.own('chat.permission_expiry_update', (event) => {
    conn.flush();
    useChatStore.getState().updatePermissionExpiry(event.chatId, event.requestId, event.expiry);
  });
}
