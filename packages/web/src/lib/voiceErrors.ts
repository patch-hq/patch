// A voice error from the host, as a toast: the table's words and next step
// (`voiceToast`), with the raw code and message on the console for the problem
// report. The detail is never the host's own text.

import { rawOf, voiceToast, type VoiceFailure } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { hostNameOf, usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { openRef } from './open.js';
import { openFeatureSetup } from './featureSetup.js';

/** The name of the host `chatId` lives on, when this surface knows it. */
function hostNameFor(chatId: string | undefined): string | undefined {
  const hostId = chatId === undefined ? undefined : useChatStore.getState().chats[chatId]?.hostId;
  if (hostId === undefined) return undefined;
  const name = hostNameOf(usePresenceStore.getState().hosts[hostId], hostId).trim();
  return name === '' ? undefined : name;
}

export function pushVoiceError(
  failure: VoiceFailure,
  opts: { chatId?: string; retry?: () => void } = {},
): void {
  console.error(`[patch-voice] ${rawOf(failure)}`);
  const toast = voiceToast(
    failure,
    {
      'voice-settings': () => openRef({ kind: 'settings', page: 'voice' }),
      'report-problem': () => openRef({ kind: 'settings', page: 'report' }),
      'set-up-voice': () => openFeatureSetup('voice'),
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
