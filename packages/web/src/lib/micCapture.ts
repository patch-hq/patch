// The one owner of the microphone. Nothing else in the web app calls
// getUserMedia for audio input: a consumer subscribes and receives 16 kHz mono
// PCM16 frames, and keeps whatever it needs of them itself.
//
// The mic is read as INPUT with MediaStreamTrackProcessor, so there is no
// AudioContext: no output device is woken, and no rendering clock sets the pace
// (a sinkless context ran at ~40% of real time on macOS Chromium).
// Chrome and the desktop app only. If MediaStreamTrackProcessor is missing the
// subscription fails; there is no other path.

import { createPcm16Downsampler } from './pcmDownsample.js';
import { loadMicDeviceId, micConstraints } from './micDevice.js';

/** How long the device stays open after the last subscriber leaves: a dictation, its preview and the next clip follow within seconds, and reopening between them flickers the OS mic indicator. */
export const CLOSE_GRACE_MS = 1500;

/** The model hears the real room: echo cancellation on (it must not hear its own voice), noise suppression and automatic gain off. */
export const CALL_MIC_PROCESSING: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: false,
  autoGainControl: false,
};

export interface MicFrame {
  /** 16 kHz mono PCM16. Shared between subscribers: read it, do not modify it. */
  pcm: Int16Array;
  /** Input level 0..1 for this frame. */
  level: number;
  /** 16 kHz samples published before this frame, since the app started. */
  index: number;
}

export interface MicSubscriber {
  /** Needs echo cancellation (a call is, or may be, playing). The stream uses call processing while any subscriber does. */
  call?: boolean;
  onFrame(frame: MicFrame): void;
  /** The mic stopped or could not be read. The subscription is over. */
  onError?(err: Error): void;
}

export interface MicCapture {
  /** Resolves once frames are flowing; rejects if the mic cannot be opened. Returns the unsubscribe. */
  subscribe(sub: MicSubscriber): Promise<() => void>;
}

/** The WebCodecs class that reads a track as audio frames; not yet in TypeScript's DOM types. */
export type TrackProcessorCtor = new (init: { track: MediaStreamTrack }) => {
  readable: ReadableStream<AudioData>;
};

export interface MicCaptureDeps {
  getUserMedia?(constraints: MediaStreamConstraints): Promise<MediaStream>;
  TrackProcessor?: TrackProcessorCtor;
}

interface Session {
  call: boolean;
  dead: boolean;
  stream: MediaStream | null;
  reader: ReadableStreamDefaultReader<AudioData> | null;
  ready: Promise<void>;
}

export function createMicCapture(deps: MicCaptureDeps = {}): MicCapture {
  const getMedia =
    deps.getUserMedia ?? ((c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c));
  const subs = new Set<MicSubscriber>();
  let session: Session | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let published = 0;

  const wantsCall = (): boolean => [...subs].some((s) => s.call === true);

  function constraints(call: boolean): MediaStreamConstraints {
    if (!call) return micConstraints();
    const id = loadMicDeviceId();
    return {
      audio: { ...(id ? { deviceId: { exact: id } } : {}), ...CALL_MIC_PROCESSING },
    };
  }

  function stopSession(s: Session): void {
    s.dead = true;
    void s.reader?.cancel().catch(() => {});
    for (const t of s.stream?.getTracks() ?? []) t.stop();
    if (session === s) session = null;
  }

  function fail(s: Session, err: Error): void {
    if (s.dead) return;
    stopSession(s);
    const doomed = [...subs];
    subs.clear();
    if (doomed.length === 0) console.error('[patch-voice] microphone failed with no listener', err);
    for (const sub of doomed) sub.onError?.(err);
  }

  async function pump(s: Session, reader: ReadableStreamDefaultReader<AudioData>): Promise<void> {
    let rate = 0;
    let down: (input: Float32Array) => Int16Array = () => new Int16Array(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done || value === undefined) throw new Error('Microphone stopped');
      if (s.dead) {
        value.close();
        return;
      }
      const input = new Float32Array(value.numberOfFrames);
      value.copyTo(input, { planeIndex: 0, format: 'f32-planar' });
      if (value.sampleRate !== rate) {
        rate = value.sampleRate;
        down = createPcm16Downsampler(rate);
      }
      value.close();
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) sumSq += (input[i] ?? 0) ** 2;
      const pcm = down(input);
      if (pcm.length === 0) continue;
      const frame: MicFrame = {
        pcm,
        level: Math.min(1, Math.sqrt(sumSq / input.length) * 4),
        index: published,
      };
      published += pcm.length;
      for (const sub of [...subs]) {
        try {
          sub.onFrame(frame);
        } catch (e) {
          console.error('[patch-voice] a microphone listener threw', e);
        }
      }
    }
  }

  function open(call: boolean): Session {
    const s: Session = { call, dead: false, stream: null, reader: null, ready: Promise.resolve() };
    s.ready = (async () => {
      const Processor =
        deps.TrackProcessor ??
        (globalThis as { MediaStreamTrackProcessor?: TrackProcessorCtor })
          .MediaStreamTrackProcessor;
      if (!Processor) {
        throw new Error(
          'Microphone capture needs MediaStreamTrackProcessor (Chrome or the Patch desktop app)',
        );
      }
      const stream = await getMedia(constraints(call));
      if (s.dead) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      s.stream = stream;
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error('Microphone stream has no audio track');
      track.addEventListener('ended', () => fail(s, new Error('Microphone stopped')));
      s.reader = new Processor({ track }).readable.getReader();
      void pump(s, s.reader).catch((e: unknown) => fail(s, e as Error));
    })().catch((e: unknown) => {
      stopSession(s);
      throw e;
    });
    return s;
  }

  function reconcile(): Promise<void> {
    const call = wantsCall();
    if (session && session.call === call) return session.ready;
    if (session) stopSession(session);
    session = open(call);
    return session.ready;
  }

  return {
    async subscribe(sub: MicSubscriber): Promise<() => void> {
      clearTimeout(graceTimer);
      subs.add(sub);
      try {
        await reconcile();
      } catch (e) {
        subs.delete(sub);
        throw e;
      }
      let left = false;
      return () => {
        if (left) return;
        left = true;
        subs.delete(sub);
        if (subs.size === 0) {
          graceTimer = setTimeout(() => {
            if (session && subs.size === 0) stopSession(session);
          }, CLOSE_GRACE_MS);
        } else if (session && session.call !== wantsCall()) {
          const s = session;
          reconcile().catch((e: unknown) => fail(s, e as Error));
        }
      };
    },
  };
}

let current: MicCapture = createMicCapture();

export function subscribeMic(sub: MicSubscriber): Promise<() => void> {
  return current.subscribe(sub);
}

/** Test seam: replace the capture every consumer shares. Pass null to restore the real one. */
export function useMicCapture(impl: MicCapture | null): void {
  current = impl ?? createMicCapture();
}
