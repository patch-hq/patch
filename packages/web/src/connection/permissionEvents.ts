// What this browser does when a permission or question is asked or answered.

import type { WireEvent } from '@patch/wire';
import { useVoiceStore } from '../stores/voiceStore.js';

type PermissionRequest = Extract<WireEvent, { type: 'chat.permission_request' }>;

/** A question asked while a voice note or call is on that chat shows the voice banner: only that chat, and never AskUserQuestion, which is answered by picking an option. */
export function observePermissionRequest(event: PermissionRequest): void {
  const voice = useVoiceStore.getState();
  const sessionChatId = voice.call?.chatId ?? voice.note?.chatId ?? null;
  if (sessionChatId === event.chatId && event.request.tool !== 'AskUserQuestion') {
    voice.setPermission({
      requestId: event.requestId,
      chatId: event.chatId,
      summary: event.request.description ?? `Approve ${event.request.tool}?`,
      ...(event.request.sensitive !== undefined ? { sensitive: event.request.sensitive } : {}),
    });
  }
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
