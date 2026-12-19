// A voice error from the host, as a toast: the table's words and next step
// (`voiceToast`). The detail is never the host's own text; the raw code and
// message are logged by whoever received the frame (`voice.problem`).

import { Linking } from 'react-native';
import { router, type Href } from 'expo-router';
import { getRecordingPermissionsAsync } from 'expo-audio';
import { voiceToast, type VoiceFailure } from '@patch/wire';
import { useChatStore } from '../stores/chatStore';
import { hostNameOf, usePresenceStore } from '../stores/presenceStore';
import { useUiStore } from '../stores/uiStore';
import { ensurePermission } from './permissionGate';

/** Ask for the microphone if the phone hasn't allowed it; otherwise it is another app's doing, so open the phone's settings. */
async function fixMicrophone(): Promise<void> {
  if ((await getRecordingPermissionsAsync()).granted) await Linking.openSettings();
  else await ensurePermission('microphone');
}

function hostNameFor(chatId: string | undefined): string | undefined {
  const hostId = chatId === undefined ? undefined : useChatStore.getState().chats[chatId]?.hostId;
  if (hostId === undefined || hostId === '') return undefined;
  return hostNameOf(usePresenceStore.getState().hosts[hostId], hostId);
}

/** The failure's one sentence, for the call strip. */
export function voiceSentence(failure: VoiceFailure, chatId?: string): string {
  return voiceToast(failure, {}, hostNameFor(chatId)).detail;
}

export function pushVoiceError(
  failure: VoiceFailure,
  opts: { chatId?: string | undefined; retry?: () => void } = {},
): void {
  const toast = voiceToast(
    failure,
    {
      'voice-settings': () => router.push('/settings/voice' as Href),
      'set-up-voice': () => router.push('/settings/voice' as Href),
      'report-problem': () => router.push('/settings/report' as Href),
      'mic-settings': () => void fixMicrophone(),
      ...(opts.retry ? { retry: opts.retry } : {}),
    },
    hostNameFor(opts.chatId),
  );
  useUiStore.getState().pushError(toast.title, {
    detail: toast.detail,
    ...(toast.action ? { action: toast.action } : {}),
    ...(toast.retry ? { retry: toast.retry } : {}),
  });
}
