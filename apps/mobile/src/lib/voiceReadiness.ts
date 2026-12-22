// Voice features are checked when the user engages with them (spec/07 §
// Readiness): a toggle, a call button, the mic. A gap is an invitation with a
// one-step fix, never an error. The requirements are the wire model's, the same
// ones the host refuses by. Nothing known yet (preferences not loaded, host not
// reported) is not a gap: the host decides, and says so in the same words.

import { router, type Href } from 'expo-router';
import {
  dictationEngineFor,
  type DictationEngine,
  type VoiceFeature,
  type VoiceGap,
} from '@patch/wire/audio';
import { requirePreferences, useChatStore, usePreferencesStore, voiceGap } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { voiceConfigOrNull } from './preferences';

/** The invitation: what is missing, and a button that opens the fix. */
function inviteSetup(gap: VoiceGap): void {
  const fix = gap.fix;
  useUiStore
    .getState()
    .pushInvitation(
      'Voice needs setup',
      fix === null
        ? undefined
        : { label: 'Set up', run: () => router.push(`/settings/${fix.page}` as Href) },
      gap.message,
    );
}

/** True when `feature` can run; otherwise shows the invitation and returns false. */
export function ensureVoiceReady(feature: VoiceFeature, hostId?: string): boolean {
  const gap = voiceGap(feature, hostId);
  if (gap === null) return true;
  inviteSetup(gap);
  return false;
}

/** The engine this phone dictates on: its own choice, else the phone's. */
function ownDictationEngine(): DictationEngine | null {
  const config = voiceConfigOrNull();
  if (config === null) return null;
  const { details } = usePreferencesStore.getState();
  const own = details?.devices.find((d) => d.isCurrent)?.surfaceId;
  return dictationEngineFor(config.dictation, 'mobile', {
    surfaceId: own,
    deviceDictation: requirePreferences().deviceDictation,
  });
}

/** Dictation or a voice note on `chatId`, checked at the press. */
export function ensureDictationReady(chatId: string): boolean {
  const engine = ownDictationEngine();
  if (engine === null) return true;
  return ensureVoiceReady(
    { feature: 'dictation', engine },
    useChatStore.getState().chats[chatId]?.hostId,
  );
}
