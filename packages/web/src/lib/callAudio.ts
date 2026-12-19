// The call's audio devices on web and desktop (spec/07 § The call's audio devices): which
// microphones and speakers or headphones there are, which the call is really using, and
// moving the live call to another. The phone's output picker does this from what Android
// offers; here it is the browser's device list, which fires `devicechange` when a headset is
// plugged in or a Bluetooth device connects.
//
// Everything that plays the call's sound (the relayed call's player, a direct call's player,
// the OpenAI voice, the call's own sounds) registers as a sink here, and the chosen output is
// set on each. The microphone is owned by micCapture; a switch restarts it on the chosen device.

import { create } from 'zustand';
import { logCall } from './callLog.js';
import { micInUse, restartMic } from './micCapture.js';
import { getCallMicDeviceId, setCallMicDeviceId } from './micDevice.js';

/** Anything the browser can send sound to: an AudioContext or a media element. */
export type SoundSink = AudioContext | HTMLMediaElement;

/** `setSinkId` is in Chromium (the desktop app and Chrome) but not in TypeScript's DOM types. */
type Routable = { setSinkId?: (id: string) => Promise<void> };

export interface CallDevice {
  /** The browser's id for it: what a switch asks for. */
  id: string;
  label: string;
}

export interface CallAudioState {
  inputs: CallDevice[];
  outputs: CallDevice[];
  /** The microphone the call is reading from, once it is open and listed. */
  inputId: string | null;
  /** The output the call is heard on, once listed. */
  outputId: string | null;
  /** Whether this browser can send sound to a chosen output at all. */
  canChooseOutput: boolean;
}

const EMPTY: CallAudioState = {
  inputs: [],
  outputs: [],
  inputId: null,
  outputId: null,
  canChooseOutput: false,
};

export const useCallAudio = create<CallAudioState>(() => EMPTY);

/** '' is the system default; the output sinks follow it on their own when it changes. */
let chosenOutput = '';
const sinks = new Set<SoundSink>();
let devices: Pick<
  MediaDevices,
  'enumerateDevices' | 'addEventListener' | 'removeEventListener'
> | null = null;
let watchers = 0;

const VIRTUAL = new Set(['default', 'communications']);

function sinkSupport(): boolean {
  return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
}

async function setSink(sink: SoundSink, id: string): Promise<void> {
  const routable = sink as Routable;
  if (routable.setSinkId === undefined) {
    if (id === '') return;
    throw new Error('this browser cannot send the call to another speaker');
  }
  await routable.setSinkId(id);
}

/** Register something that plays the call's sound; it is put on the chosen output now and whenever that changes. */
export function registerCallSink(sink: SoundSink): () => void {
  sinks.add(sink);
  if (chosenOutput !== '') {
    setSink(sink, chosenOutput).catch((e: unknown) =>
      logCall(`could not put the call's sound on the chosen output: ${(e as Error).message}`),
    );
  }
  return () => sinks.delete(sink);
}

/** What the browser lists, with the system default resolved to the real device behind it. */
async function list(): Promise<CallAudioState> {
  if (devices === null) return EMPTY;
  const all = await devices.enumerateDevices();
  const named = (kind: MediaDeviceKind, noun: string): CallDevice[] =>
    all
      .filter((d) => d.kind === kind && !VIRTUAL.has(d.deviceId))
      .map((d, i) => ({ id: d.deviceId, label: d.label || `${noun} ${i + 1}` }));
  const inputs = named('audioinput', 'Microphone');
  const outputs = named('audiooutput', 'Speaker');
  const behindDefault = (kind: MediaDeviceKind): string | null => {
    const group = all.find((d) => d.kind === kind && d.deviceId === 'default')?.groupId ?? '';
    if (group === '') return null;
    return (
      all.find((d) => d.kind === kind && d.deviceId !== 'default' && d.groupId === group)
        ?.deviceId ?? null
    );
  };
  const mic = micInUse();
  const inputId =
    mic === null
      ? null
      : mic.deviceId === 'default' || mic.deviceId === ''
        ? behindDefault('audioinput')
        : mic.deviceId;
  const outputId = chosenOutput === '' ? behindDefault('audiooutput') : chosenOutput;
  return {
    inputs,
    outputs,
    inputId: inputId !== null && inputs.some((d) => d.id === inputId) ? inputId : null,
    outputId: outputId !== null && outputs.some((d) => d.id === outputId) ? outputId : null,
    canChooseOutput: sinkSupport(),
  };
}

/** Read the devices again and, when the output the user chose has gone, say so and go back to the system default. */
export async function refreshCallDevices(): Promise<void> {
  let next = await list();
  if (chosenOutput !== '' && !next.outputs.some((d) => d.id === chosenOutput)) {
    logCall('the output the call was moved to is gone; back to the system default');
    chosenOutput = '';
    await Promise.all([...sinks].map((s) => setSink(s, '')));
    next = await list();
  }
  useCallAudio.setState(next);
}

/**
 * Follow the browser's devices while a call is up: the lists, and what the call is on, stay
 * current as a headset is plugged in or a Bluetooth device connects. Returns the stop, which
 * puts the call's output and microphone back to the defaults for the next call.
 */
export function watchCallDevices(
  media:
    | Pick<MediaDevices, 'enumerateDevices' | 'addEventListener' | 'removeEventListener'>
    | undefined = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices,
): () => void {
  if (media === undefined) throw new Error('call devices: this browser has no media devices');
  devices = media;
  watchers += 1;
  const onChange = (): void => {
    void refreshCallDevices().catch((e: unknown) =>
      console.error('call devices: could not list audio devices', e),
    );
  };
  media.addEventListener('devicechange', onChange);
  onChange();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    media.removeEventListener('devicechange', onChange);
    watchers -= 1;
    if (watchers > 0) return;
    // The next call, and the call sounds between calls, start on the system default.
    const moved = chosenOutput !== '';
    chosenOutput = '';
    if (moved) {
      for (const s of sinks) {
        setSink(s, '').catch((e: unknown) =>
          logCall(`could not put a sound back on the system default: ${(e as Error).message}`),
        );
      }
    }
    setCallMicDeviceId(null);
    devices = null;
    useCallAudio.setState(EMPTY);
  };
}

/** Move the live call's sound to `id`. Rejects, and leaves the call where it was, if the browser refuses. */
export async function chooseCallOutput(id: string): Promise<void> {
  const before = chosenOutput;
  chosenOutput = id;
  try {
    await Promise.all([...sinks].map((s) => setSink(s, id)));
  } catch (e) {
    chosenOutput = before;
    await Promise.all([...sinks].map((s) => setSink(s, before))).catch(() => {});
    await refreshCallDevices();
    throw new Error(`could not move the call to that speaker: ${(e as Error).message}`);
  }
  logCall(`call output moved to ${id === '' ? 'the system default' : id}`);
  await refreshCallDevices();
}

/** Move the live call's microphone to `id`: the mic is reopened on it and the call carries on. */
export async function chooseCallInput(id: string): Promise<void> {
  const before = getCallMicDeviceId();
  setCallMicDeviceId(id);
  try {
    await restartMic();
  } catch (e) {
    setCallMicDeviceId(before);
    throw new Error(`could not move the call to that microphone: ${(e as Error).message}`);
  }
  logCall(`call microphone moved to ${id}`);
  await refreshCallDevices();
}
