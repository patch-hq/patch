// The account preferences the phone reads outside a screen (spec/14 § `/settings` details).
//
// Three of them matter to a voice session. The address word a quiet call gates
// utterances on (spec/07 § Session modes), the voice config (dictation and
// voice devices) and the voice agent setup (spec/07 § The voice agent). The
// HOST is what picks the engine for a session; the phone reads the setup only
// to name the provider and model on the call bar. They are NOT defaulted:
// until the server has actually answered, a session carries no address word
// rather than a guess the host would enforce, and the call bar names no engine
// rather than a guess.

import { usePreferencesStore, type AccountPreferences } from '@patch/client';
import { handsFreeSpeechSettings } from '@patch/wire/smart-turn';
import type { CallMode, VoiceAgentSetting, VoiceConfig } from '@patch/wire/audio';

/** Load the account's preferences into the store; a failure is thrown for the caller to say. */
export async function loadPreferences(): Promise<AccountPreferences> {
  await usePreferencesStore.getState().load();
  const { error, preferences } = usePreferencesStore.getState();
  if (error !== null) throw new Error(error);
  return preferences;
}

function loadedPreferences(): AccountPreferences | null {
  const { loaded, preferences } = usePreferencesStore.getState();
  return loaded ? preferences : null;
}

/**
 * Hands-free follow-up window, in seconds (spec/07 § Session modes): 0 (off)
 * until the preferences have loaded.
 */
export function handsFreeFollowUpSeconds(): number {
  return loadedPreferences()?.handsFreeFollowUpSeconds ?? 0;
}

/**
 * The account's direct-call speech settings, which a hands-free session carries so
 * the host ends utterances the way a direct call does (spec/07 § Session modes).
 * Nothing until the preferences have loaded, like the address word.
 */
export function handsFreeSpeech(): {
  turnComplete?: number;
  vadThreshold?: number;
  minSpeechMs?: number;
} {
  const prefs = loadedPreferences();
  return prefs ? handsFreeSpeechSettings(prefs) : {};
}

/**
 * Pause when quiet for, in minutes (spec/07 § Pause): 0 (off) until the
 * preferences have loaded, so a call never pauses on a guess.
 */
export function pauseWhenQuietMinutes(): number {
  return loadedPreferences()?.pauseWhenQuietMinutes ?? 0;
}

/** The account's voice config, or null until the preferences have loaded. */
export function voiceConfigOrNull(): VoiceConfig | null {
  return loadedPreferences()?.voiceConfig ?? null;
}

/** How calls are answered, or null until the preferences have loaded. */
export function callModeOrNull(): CallMode | null {
  return loadedPreferences()?.callMode ?? null;
}

/** The account's voice agent setup, or null until the preferences have loaded. */
export function voiceAgentOrNull(): VoiceAgentSetting | null {
  return loadedPreferences()?.voiceAgent ?? null;
}
