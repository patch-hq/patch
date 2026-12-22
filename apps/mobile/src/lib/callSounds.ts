// The sounds a call makes (spec/07 § Call sounds), played by the phone itself
// from bundled files: nothing comes from the provider, nothing needs the
// network, so the reconnecting sound plays with no signal at all.
//
// They play natively (PatchCallSoundsModule) as call signalling that holds no
// audio focus of its own: a player that asked for focus — as expo-av does —
// loses it to the call the instant the call takes its own, and stops, which is
// what silenced the connecting sound a few milliseconds after the tap.
//
// Every sound is preloaded at app start (preloadCallSounds), so starting one is
// immediate. A one-off sound plays once. A looping one (connecting, reconnecting, agent
// calling, agent working) repeats until it is stopped. A failure to play is
// surfaced, not swallowed.
import { usePreferencesStore, type AccountPreferences } from '@patch/client';
import { Image, NativeModules, Platform } from 'react-native';
import { CALL_SOUND_VOLUME_DEFAULT, CALL_SOUND_VOLUME_MAX } from '@patch/wire';
import { CALL_SOUND_ASSETS } from './callSoundAssets';

export type CallSoundName =
  | 'connecting'
  | 'connected'
  | 'passed-to-agent'
  | 'reconnecting'
  | 'reconnected'
  | 'paused'
  | 'ended'
  | 'agent-calling'
  | 'agent-working'
  | 'switched'
  | 'failed';

type LoopingSound = 'connecting' | 'reconnecting' | 'agent-calling' | 'agent-working';
/** A one-off sound: any call sound that does not loop. */
type CallCue = Exclude<CallSoundName, LoopingSound>;

interface PatchCallSoundsNative {
  preload(name: string, uri: string, loop: boolean): Promise<void>;
  start(name: string): Promise<void>;
  stop(name: string): Promise<void>;
  setVolume(volume: number): Promise<void>;
}

function native(): PatchCallSoundsNative {
  if (Platform.OS !== 'android') {
    throw new Error(`call sounds play through the Android voice service; ${Platform.OS} has none`);
  }
  const mod = (NativeModules as Record<string, unknown>)['PatchCallSounds'];
  if (!mod) {
    throw new Error(
      'PatchCallSounds native module missing — is PatchVoiceAudioServicePackage registered?',
    );
  }
  return mod as PatchCallSoundsNative;
}

/** The bundled file behind a sound: a resource name when embedded, a file URI from an update. */
function uriOf(name: CallSoundName): string {
  const source = Image.resolveAssetSource(CALL_SOUND_ASSETS[name]);
  if (!source) throw new Error(`call sound ${name} has no bundled file`);
  return source.uri;
}

const LOOPING: ReadonlySet<CallSoundName> = new Set([
  'connecting',
  'reconnecting',
  'agent-calling',
  'agent-working',
]);

/** Hold the native player at the call sound volume setting, now and whenever it changes. */
function followVolume(mod: PatchCallSoundsNative): Promise<void> {
  let applied: number | null = null;
  const follow = (preferences: AccountPreferences | null): Promise<void> => {
    if (preferences === null) return Promise.resolve();
    const next = (preferences.callSoundVolume ?? CALL_SOUND_VOLUME_DEFAULT) / CALL_SOUND_VOLUME_MAX;
    if (next === applied) return Promise.resolve();
    applied = next;
    return mod.setVolume(next);
  };
  usePreferencesStore.subscribe((s) => {
    follow(s.preferences).catch((e: unknown) => console.error('call sound:', (e as Error).message));
  });
  return follow(usePreferencesStore.getState().preferences);
}

/**
 * Prepare every sound in the native player, once, at app start: a press then
 * starts the connecting sound with nothing to open or decode first. Anything
 * that fails to load is surfaced here, not at the first call.
 */
export async function preloadCallSounds(): Promise<void> {
  const mod = native();
  await followVolume(mod);
  await Promise.all(
    (Object.keys(CALL_SOUND_ASSETS) as CallSoundName[]).map((name) =>
      mod.preload(name, uriOf(name), LOOPING.has(name)),
    ),
  );
}

/**
 * How long each one-off sound lasts, in ms (the bundled file's length; a test
 * holds these to the files). Letting go of the call's audio route waits for
 * the last one to finish: a cue still sounding as call audio after the route
 * is released makes Android's Bluetooth service bring the headset's call link
 * back up and keep it, so the headset's mic stays taken from other devices.
 */
export const CUE_MS: Readonly<Record<CallCue, number>> = {
  connected: 500,
  'passed-to-agent': 650,
  reconnected: 500,
  paused: 600,
  ended: 750,
  switched: 500,
  failed: 700,
};

/** Slack for the player starting a little after the press. */
const CUE_START_SLACK_MS = 250;

/** When the last one-off sound started will have finished (epoch ms). */
let quietAt = 0;

/** Resolves once no one-off call sound is still playing. */
export function callSoundsQuiet(): Promise<void> {
  const wait = quietAt - Date.now();
  if (wait <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, wait));
}

export async function playCallSound(cue: CallCue): Promise<void> {
  quietAt = Math.max(quietAt, Date.now() + CUE_MS[cue] + CUE_START_SLACK_MS);
  try {
    await native().start(cue);
  } catch (e) {
    console.error('call sound:', (e as Error).message);
  }
}

/** Each playing loop, by the start that owns it. */
const loops = new Map<LoopingSound, symbol>();

/** Start a looping sound; starting one already playing does nothing. */
export async function startCallSoundLoop(name: LoopingSound): Promise<void> {
  if (loops.has(name)) return;
  const mine = Symbol(name);
  loops.set(name, mine);
  try {
    await native().start(name);
  } catch (e) {
    if (loops.get(name) === mine) loops.delete(name);
    console.error('call sound:', (e as Error).message);
  }
}

export async function stopCallSoundLoop(name: LoopingSound): Promise<void> {
  if (!loops.delete(name)) return;
  try {
    await native().stop(name);
  } catch (e) {
    console.error('call sound:', (e as Error).message);
  }
}

/** Start or stop a looping sound to match whether its state holds. */
export function syncCallSoundLoop(name: LoopingSound, on: boolean): void {
  void (on ? startCallSoundLoop(name) : stopCallSoundLoop(name));
}

/** Every looping sound playing now. */
export function playingCallSoundLoops(): LoopingSound[] {
  return [...loops.keys()];
}
