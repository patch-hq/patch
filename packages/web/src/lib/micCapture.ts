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
import { createLevelLog, logCall } from './callLog.js';
import {
  getCallMicDeviceId,
  loadMicDeviceId,
  micConstraints,
  setCallMicDeviceId,
} from './micDevice.js';

/** How long the device stays open after the last subscriber leaves: a dictation, its preview and the next clip follow within seconds, and reopening between them flickers the OS mic indicator. */
export const CLOSE_GRACE_MS = 1500;

/** Frames (10 ms each) the processor holds while the page is busy. Chrome's default holds about 100 ms, so a long render dropped the audio behind it. */
export const MIC_BUFFER_FRAMES = 300;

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
  /** Resolves once the first audio frame has arrived — the mic is really delivering sound, not just opened; rejects if it cannot be opened or never delivers. Returns the unsubscribe. */
  subscribe(sub: MicSubscriber): Promise<() => void>;
  /**
   * A clone of the open mic's track, for a WebRTC sender that needs the track
   * itself. It is the caller's to stop, and its `enabled` is its own (muting a
   * call does not mute a dictation). Throws when nothing is subscribed.
   */
  micTrack(): MediaStreamTrack;
  /** The device the open mic is really reading from (its track's `deviceId` and label), or null when none is open. */
  inUse(): { deviceId: string; label: string } | null;
  /** Close and reopen the mic on whatever the constraints now say (the call's mic was switched). Rejects if it cannot be opened; the subscribers are told too. */
  restart(): Promise<void>;
  /** Called with the new track each time the mic is reopened under the subscribers, so a WebRTC sender can follow it. */
  onReopened(listener: () => void): () => void;
}

/** The WebCodecs class that reads a track as audio frames; not yet in TypeScript's DOM types. */
export type TrackProcessorCtor = new (init: {
  track: MediaStreamTrack;
  maxBufferSize?: number;
}) => {
  readable: ReadableStream<AudioData>;
};

export interface MicCaptureDeps {
  getUserMedia?(constraints: MediaStreamConstraints): Promise<MediaStream>;
  /** Where `devicechange` fires. Defaults to `navigator.mediaDevices`. */
  mediaDevices?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  TrackProcessor?: TrackProcessorCtor;
}

/** A mic that ends again sooner than this after opening is broken, not changed under us. */
const MIN_SESSION_MS = 1000;

/** An open mic that delivers no frames for this long is wedged (a device switch can leave a live-looking track that never speaks): reopen it. */
export const STALL_MS = 3000;
const STALL_CHECK_MS = 1000;

interface Session {
  call: boolean;
  openedAt: number;
  stopListening(): void;
  /** `Date.now()` of the latest frame, or of the open before the first. */
  lastFrameAt: number;
  dead: boolean;
  stream: MediaStream | null;
  reader: ReadableStreamDefaultReader<AudioData> | null;
  ready: Promise<void>;
  /** `performance.now()` marks along the open, so a slow start says where the time went. */
  timing: OpenTiming;
}

interface OpenTiming {
  start: number;
  mediaGranted?: number;
  readerReady?: number;
  firstFrame?: number;
}

function describeTiming(t: OpenTiming): string {
  const ms = (at: number | undefined): string =>
    at === undefined ? 'n/a' : `${Math.round(at - t.start)}ms`;
  return `getUserMedia ${ms(t.mediaGranted)}, reader ${ms(t.readerReady)}, first frame ${ms(t.firstFrame)}`;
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
    const id = getCallMicDeviceId() ?? loadMicDeviceId();
    return {
      audio: { ...(id ? { deviceId: { exact: id } } : {}), ...CALL_MIC_PROCESSING },
    };
  }

  function stopSession(s: Session): void {
    s.dead = true;
    s.stopListening();
    void s.reader?.cancel().catch(() => {});
    for (const t of s.stream?.getTracks() ?? []) t.stop();
    if (session === s) session = null;
  }

  function failAll(err: Error): void {
    if (session) stopSession(session);
    const doomed = [...subs];
    subs.clear();
    if (doomed.length === 0) console.error('[patch-voice] microphone failed with no listener', err);
    for (const sub of doomed) sub.onError?.(err);
  }

  function fail(s: Session, err: Error): void {
    if (!s.dead) {
      logCall(`mic failed: ${err.message}`);
      failAll(err);
    }
  }

  /** The mic changed under us (unplugged, or the default input switched): carry on with whatever it is now. */
  function reopen(s: Session, why: 'devicechange' | 'ended' | 'stalled'): void {
    if (s.dead || session !== s) return;
    logCall(
      `mic reopening (${why}) after ${Math.round((Date.now() - s.openedAt) / 1000)}s, last audio ${Math.round((Date.now() - s.lastFrameAt) / 1000)}s ago`,
    );
    // Plugging headphones in fires several devicechange events in a burst; one landing on a mic we just reopened is not a broken mic.
    if (why !== 'devicechange' && Date.now() - s.openedAt < MIN_SESSION_MS) {
      fail(s, new Error('Microphone stopped'));
      return;
    }
    stopSession(s);
    reopenFresh(s.call);
  }

  /** Open a replacement session; a mic the call was switched to that has gone is dropped for the saved choice, and that is logged. */
  function reopenFresh(call: boolean): void {
    const next = open(call);
    session = next;
    next.ready.then(
      () => announceReopened(),
      (e: unknown) => {
        const err = e as Error;
        const gone = err.name === 'OverconstrainedError' || err.name === 'NotFoundError';
        if (gone && call && getCallMicDeviceId() !== null) {
          logCall(`the call's microphone is gone (${err.message}); back to the saved microphone`);
          setCallMicDeviceId(null);
          reopenFresh(call);
          return;
        }
        failAll(new Error(`Microphone changed and could not be reopened: ${err.message}`));
      },
    );
  }

  const reopenListeners = new Set<() => void>();
  function announceReopened(): void {
    for (const l of [...reopenListeners]) {
      try {
        l();
      } catch (e) {
        console.error('[patch-voice] a microphone reopen listener threw', e);
      }
    }
  }

  async function pump(
    s: Session,
    reader: ReadableStreamDefaultReader<AudioData>,
    onFirstFrame: () => void,
  ): Promise<void> {
    let rate = 0;
    let firstFrame = true;
    const logLevel = createLevelLog('mic');
    let down: (input: Float32Array) => Int16Array = () => new Int16Array(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done || value === undefined) throw new Error('Microphone stopped');
      if (s.dead) {
        value.close();
        return;
      }
      if (firstFrame) {
        firstFrame = false;
        s.timing.firstFrame = performance.now();
        logCall(
          `mic open "${s.stream?.getAudioTracks()[0]?.label ?? ''}" ${value.sampleRate}Hz: ${describeTiming(s.timing)}`,
        );
        onFirstFrame();
      }
      s.lastFrameAt = Date.now();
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
      logLevel(sumSq / input.length);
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
    const devices =
      deps.mediaDevices ?? (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);
    const onDeviceChange = (): void => reopen(s, 'devicechange');
    const watchdog = setInterval(() => {
      if (!s.dead && s.reader && Date.now() - s.lastFrameAt > STALL_MS) {
        reopen(s, 'stalled');
      }
    }, STALL_CHECK_MS);
    const s: Session = {
      call,
      openedAt: Date.now(),
      lastFrameAt: Date.now(),
      dead: false,
      stream: null,
      reader: null,
      ready: Promise.resolve(),
      timing: { start: performance.now() },
      stopListening: () => {
        clearInterval(watchdog);
        devices?.removeEventListener('devicechange', onDeviceChange);
      },
    };
    devices?.addEventListener('devicechange', onDeviceChange);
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
      s.timing.mediaGranted = performance.now();
      if (s.dead) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      s.stream = stream;
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error('Microphone stream has no audio track');
      track.addEventListener('ended', () => reopen(s, 'ended'));
      track.addEventListener('mute', () =>
        logCall(`mic track muted by the system ("${track.label}")`),
      );
      track.addEventListener('unmute', () => logCall(`mic track unmuted ("${track.label}")`));
      s.reader = new Processor({ track, maxBufferSize: MIC_BUFFER_FRAMES }).readable.getReader();
      s.timing.readerReady = performance.now();
      s.lastFrameAt = Date.now();
      // `ready` waits for the first frame, so a subscriber is told the mic is
      // open only when sound is arriving. A mic that fails before that rejects
      // `ready` (the subscriber hears it from subscribe); after it, it is a
      // failure of a mic everyone is already using.
      await new Promise<void>((resolve, reject) => {
        let heard = false;
        void pump(s, s.reader!, () => {
          heard = true;
          resolve();
        })
          .then(() => {
            if (!heard) reject(new Error('Microphone closed before it delivered any audio'));
          })
          .catch((e: unknown) => {
            if (heard) fail(s, e as Error);
            else reject(e as Error);
          });
      });
    })().catch((e: unknown) => {
      stopSession(s);
      throw e;
    });
    return s;
  }

  function reconcile(): Session {
    const call = wantsCall();
    if (session && session.call === call) return session;
    if (session) stopSession(session);
    session = open(call);
    return session;
  }

  /** Wait for the live session's first frame, following it if a subscriber with other needs replaced the session meanwhile. */
  async function whenLive(): Promise<void> {
    let s = reconcile();
    for (;;) {
      try {
        await s.ready;
      } catch (e) {
        if (session && session !== s) {
          s = session;
          continue;
        }
        throw e;
      }
      if (session === s) return;
      if (!session) throw new Error('Microphone closed before it delivered any audio');
      s = session;
    }
  }

  return {
    inUse() {
      const track = session?.stream?.getAudioTracks()[0];
      if (!track || session?.dead) return null;
      return { deviceId: track.getSettings().deviceId ?? '', label: track.label };
    },
    async restart(): Promise<void> {
      const old = session;
      if (!old || old.dead) throw new Error('the microphone is not open');
      stopSession(old);
      const next = open(old.call);
      session = next;
      try {
        await next.ready;
      } catch (e) {
        // The subscribers were listening to the mic that was just closed: say so rather than leave them deaf.
        failAll(new Error(`Microphone could not be switched: ${(e as Error).message}`));
        throw e;
      }
      announceReopened();
    },
    onReopened(listener: () => void): () => void {
      reopenListeners.add(listener);
      return () => reopenListeners.delete(listener);
    },
    micTrack(): MediaStreamTrack {
      const track = session?.stream?.getAudioTracks()[0];
      if (!track) throw new Error('the microphone is not open');
      return track.clone();
    },
    async subscribe(sub: MicSubscriber): Promise<() => void> {
      clearTimeout(graceTimer);
      subs.add(sub);
      try {
        await whenLive();
      } catch (e) {
        subs.delete(sub);
        // The failed open replaced the session the others were reading: give it back to them.
        if (subs.size > 0) whenLive().catch((err: unknown) => failAll(err as Error));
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
          whenLive().catch((e: unknown) => failAll(e as Error));
        }
      };
    },
  };
}

/**
 * Bring the browser's audio-device service up without opening a microphone, so
 * the first real open (the first press of a mic button) does not pay for it.
 * `enumerateDevices` opens no input and shows no recording indicator.
 */
export async function warmMicDevices(
  mediaDevices: Pick<MediaDevices, 'enumerateDevices'> = navigator.mediaDevices,
): Promise<void> {
  await mediaDevices.enumerateDevices();
}

let current: MicCapture = createMicCapture();

export function subscribeMic(sub: MicSubscriber): Promise<() => void> {
  return current.subscribe(sub);
}

export function micTrack(): MediaStreamTrack {
  return current.micTrack();
}

export function micInUse(): { deviceId: string; label: string } | null {
  return current.inUse();
}

export function restartMic(): Promise<void> {
  return current.restart();
}

export function onMicReopened(listener: () => void): () => void {
  return current.onReopened(listener);
}

/** Test seam: replace the capture every consumer shares. Pass null to restore the real one. */
export function useMicCapture(impl: MicCapture | null): void {
  current = impl ?? createMicCapture();
}
