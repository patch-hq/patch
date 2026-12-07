import type { MicCapture, MicFrame, MicSubscriber } from '../../lib/micCapture.js';

export interface FakeMic extends MicCapture {
  /** Subscribers right now. */
  readonly subscribers: MicSubscriber[];
  /** Publish one frame of 16 kHz PCM16 to every subscriber. */
  emit(pcm: Int16Array | number[], level?: number): void;
  /** The mic dies: every subscriber is told and dropped. */
  fail(err: Error): void;
  /** Make the next subscribe reject, as a denied permission does. */
  denyNext(err: Error): void;
}

export function createFakeMic(): FakeMic {
  const subs = new Set<MicSubscriber>();
  let published = 0;
  let deny: Error | null = null;
  return {
    get subscribers() {
      return [...subs];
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
