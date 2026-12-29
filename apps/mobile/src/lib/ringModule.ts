// The native ringer's module (VoiceAudioService's bridge), and whether the phone
// may ring full screen: Android 14+ needs the user's leave (spec/15 § Ringing
// full screen). The ring's flow is in incomingRing.ts.
//
// NO FALLBACK: on Android a missing native module throws.

import { NativeModules, Platform } from 'react-native';
import type { RingAction } from './incomingRing';

export interface RingModule {
  ring(call: { callId: string; chatId: string; title: string; reason?: string }): Promise<boolean>;
  endRing(callId: string): Promise<void>;
  ringTimer(timerId: string, title: string, body: string): Promise<void>;
  endTimerRing(timerId: string): Promise<void>;
  answeredRing(): Promise<RingAction | null>;
  canRingFullScreen(): Promise<boolean>;
  openFullScreenSettings(): Promise<void>;
}

export function ringModule(): RingModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, unknown>)['PatchVoiceAudioService'];
  if (!mod) {
    throw new Error(
      'PatchVoiceAudioService native module missing — is the package registered in MainApplication.kt?',
    );
  }
  return mod as RingModule;
}

/** Whether this phone can ring full screen (always below Android 14, and off Android). */
export async function canRingFullScreen(): Promise<boolean> {
  const mod = ringModule();
  return mod === null ? true : mod.canRingFullScreen();
}

/** Open Android's page for letting Patch ring full screen. */
export async function openFullScreenSettings(): Promise<void> {
  const mod = ringModule();
  if (mod === null) return;
  await mod.openFullScreenSettings();
}
