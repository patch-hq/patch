import type { MicCapture, MicFrame, MicSubscriber } from '../../lib/micCapture.js';

export interface FakeMic extends MicCapture {
  /** Subscribers right now. */
  readonly subscribers: MicSubscriber[];
  /** Publish one frame of 16 kHz PCM16 to every subscriber. */
  emit(pcm: Int16Array | number[], level?: number): void;
  /** The mic dies: every subscriber is told and dropped. */
  fail(err: Error): void;
  /** What `micTrack()` hands out; every call returns a fresh clone of it. */
  track: Partial<MediaStreamTrack>;
  /** The clones handed out so far. */
  readonly clones: MediaStreamTrack[];
  /** Make the next subscribe reject, as a denied permission does. */
  denyNext(err: Error): void;
}

export function createFakeMic(): FakeMic {
  const subs = new Set<MicSubscriber>();
  let published = 0;
  let deny: Error | null = null;
  const clones: MediaStreamTrack[] = [];
  return {
    track: { kind: 'audio', label: 'Fake microphone', getSettings: () => ({}) },
    clones,
    get subscribers() {
      return [...subs];
    },
    micTrack() {
      const clone = { enabled: true, stop() {}, ...this.track } as unknown as MediaStreamTrack;
      clones.push(clone);
      return clone;
    },
    async subscribe(sub) {
      if (deny) {
        const e = deny;
        deny = null;
        throw e;
      }
      subs.add(sub);
      return () => void subs.delete(sub);
    },
    emit(pcm, level = 0.5) {
      const data = pcm instanceof Int16Array ? pcm : Int16Array.from(pcm);
      const frame: MicFrame = { pcm: data, level, index: published };
      published += data.length;
      for (const s of [...subs]) s.onFrame(frame);
    },
    fail(err) {
      const doomed = [...subs];
      subs.clear();
      for (const s of doomed) s.onError?.(err);
    },
    denyNext(err) {
      deny = err;
    },
  };
}
