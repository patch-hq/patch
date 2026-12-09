// JS bridge to the Android VoiceAudioService foreground service.
//
// The service's notification is the control surface for a phone the user is not
// looking at (spec/15 § Voice tab), so this bridge is two-way: JS pushes the
// session's mode and mute state into the notification, and the notification's
// own buttons come back as `PatchVoiceAudioAction` events.
//
// NO FALLBACK: if the native module is missing on Android we throw —
// that means the prebuild didn't include PatchVoiceAudioServicePackage
// and a release build would silently lose the foreground notification.
// On non-Android (test, dev web) we no-op.

import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { AudioSessionMode } from '@patch/wire/audio';
import { callSoundsQuiet } from './callSounds';
import type { CallRoute } from '../stores/voiceStore';

/**
 * What the notification's buttons ask JS to do, and the headphones coming and
 * going (spec/07 § Pause), which JS turns into a pause or a resume.
 */
export type VoiceServiceAction =
  | 'mute'
  | 'mode'
  | 'stop'
  | 'resume'
  | 'headset_removed'
  | 'headset_added'
  /** Android put the call on hold (another call took over) and took it off again. */
  | 'hold'
  | 'unhold'
  /** Android would not register the call, so its audio is not Android's to route. */
  | 'telecom_failed'
  /** Android reports where the call's audio now is. */
  | 'route:earpiece'
  | 'route:speaker'
  | 'route:headset';

const ACTIONS: ReadonlySet<string> = new Set<VoiceServiceAction>([
  'mute',
  'mode',
  'stop',
  'resume',
  'headset_removed',
  'headset_added',
  'hold',
  'unhold',
  'telecom_failed',
  'route:earpiece',
  'route:speaker',
  'route:headset',
]);

interface PatchVoiceAudioServiceModule {
  start: (state: VoiceServiceNative) => Promise<void>;
  update: (state: VoiceServiceNative) => Promise<void>;
  stop: () => Promise<void>;
  currentRoute: () => Promise<CallRoute | null>;
  setSpeaker: (on: boolean) => Promise<void>;
}

/** How the session holds audio and what the call notification shows, as the service is told on every start and update. */
export interface VoiceServiceState {
  /** The chat's title: the caller the notification names. */
  title: string | null;
  /** When the call began (epoch ms): the notification's timer counts from here. */
  startedAt: number;
  mode: AudioSessionMode;
  muted: boolean;
  /** Paused (spec/07 § Pause): audio focus and the headset route are released. */
  paused: boolean;
  /**
   * AUDIOFOCUS_GAIN_TRANSIENT rather than GAIN: a call answered on its own for
   * an agent, so other playback pauses and resumes when it ends.
   */
  transientFocus: boolean;
  /** What the call has cost so far, as the notification prints it (`$0.02`, `≈ $0.02`); null until known. */
  cost: string | null;
  /** What the line is doing when it is not simply live (`Connecting…`, `Lost contact`); null when it is. */
  line: string | null;
}

/** What crosses to Kotlin: the state, and the chat it is for (the tap opens it). */
type VoiceServiceNative = VoiceServiceState & { chatId: string };

function getModule(): PatchVoiceAudioServiceModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, unknown>)['PatchVoiceAudioService'];
  if (!mod) {
    throw new Error(
      'PatchVoiceAudioService native module missing — is the package registered in MainApplication.kt?',
    );
  }
  return mod as PatchVoiceAudioServiceModule;
}

export async function startVoiceAudioService(
  chatId: string,
  state: VoiceServiceState,
): Promise<void> {
  const m = getModule();
  if (!m) return;
  serviceGen += 1;
  await m.start({ chatId, ...state });
}

/** Re-render the notification (and pause or retake the audio) for a running service. */
export async function updateVoiceAudioService(
  chatId: string,
  state: VoiceServiceState,
): Promise<void> {
  const m = getModule();
  if (!m) return;
  await m.update({ chatId, ...state });
}

/**
 * Where the running call's audio is now, or null if Android has not said. The
 * `route:` event can land before the listener is attached, so a call asks once
 * after subscribing.
 */
export async function currentCallRoute(): Promise<CallRoute | null> {
  const m = getModule();
  if (!m) return null;
  return m.currentRoute();
}

/** The speakerphone button: ask Android to move the call to the speaker or back to the earpiece. */
export async function setCallSpeaker(on: boolean): Promise<void> {
  const m = getModule();
  if (!m) throw new Error('the voice service is not available');
  await m.setSpeaker(on);
}

/** Bumped by every start and stop, so a stop still waiting can tell a newer call has begun. */
let serviceGen = 0;

/**
 * Stop the service, which releases the headset route, once the call's last
 * sound (the hang-up tone) has finished: see `callSoundsQuiet`. A call started
 * while it waits keeps its service.
 */
export async function stopVoiceAudioService(): Promise<void> {
  const m = getModule();
  if (!m) return;
  const mine = ++serviceGen;
  await callSoundsQuiet();
  if (serviceGen !== mine) return;
  await m.stop();
}

/**
 * Subscribe to the notification's own button presses. Returns an unsubscribe.
 * A no-op off Android, where there is no notification to press.
 */
export function onVoiceServiceAction(handler: (action: VoiceServiceAction) => void): () => void {
  if (Platform.OS !== 'android') return () => {};
  const mod = (NativeModules as Record<string, unknown>)['PatchVoiceAudioService'];
  if (!mod) return () => {};
  const emitter = new NativeEventEmitter<{ PatchVoiceAudioAction: [string] }>(mod as never);
  const sub = emitter.addListener('PatchVoiceAudioAction', (action: string) => {
    if (ACTIONS.has(action)) handler(action as VoiceServiceAction);
  });
  return () => sub.remove();
}
