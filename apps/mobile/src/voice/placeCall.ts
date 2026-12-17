// Placing a call from Patch Voice's Chats: the phone app's own call machinery,
// unchanged (src/lib/voiceCall.ts). `call` is what every call button does — the
// account's `callMode` decides between a direct call and a voice agent call;
// `hands-free` is a voice agent call that leaves the line open.

import { startCall, startVoiceCall } from '../lib/voiceCall';
import { useVoiceStore } from '../stores/voiceStore';

/**
 * Start a call on `chatId`. Resolves to the chat whose call is now underway — the
 * one asked for, or the one already on the line (a call stays on the chat it was
 * started on) — or null when no call began and the call machinery has said why.
 */
export async function placeCall(
  chatId: string,
  mode: 'call' | 'hands-free',
): Promise<string | null> {
  if (mode === 'hands-free') startVoiceCall(chatId, 'hands-free');
  else await startCall(chatId);
  const { activeSession, callPlacing } = useVoiceStore.getState();
  if (activeSession !== null) return activeSession.chatId;
  return callPlacing ? chatId : null;
}
