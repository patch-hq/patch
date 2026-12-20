// What this browser does when a permission or question is asked or answered.

import type { WireEvent } from '@patch/wire';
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
