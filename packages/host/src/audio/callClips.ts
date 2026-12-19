import type { AudioEvent } from '@patch/wire/audio';

export const CLIP_SAMPLE_RATE = 24_000;
const FRAME_SAMPLES = CLIP_SAMPLE_RATE;

/**
 * Plays audio clips into one open call, one after another, each after whatever the call's
 * voice is saying. The surface queues binary 24 kHz PCM in arrival order, so a clip sent once
 * the host has finished sending speech plays right behind it. `play` resolves when the clip
 * has been heard: false when the user spoke over it or the call ended first.
 */
export class CallClips {
  private speaking = false;
  private closed = false;
  private tail: Promise<unknown> = Promise.resolve();
  private whenQuiet: Array<() => void> = [];
  private stopPlaying: (() => void) | undefined;

  constructor(private readonly sendPcm: (pcm: Int16Array) => void) {}

  /** Every event the call's session sends to its surface. */
  observe(ev: AudioEvent): void {
    if (ev.type === 'audio.state') {
      this.speaking = ev.state === 'speaking';
      if (!this.speaking) this.release();
    } else if (ev.type === 'audio.barge_in') {
      this.stopPlaying?.();
    }
  }

  play(pcm: Int16Array): Promise<boolean> {
    const played = this.tail.then(() => this.playNow(pcm));
    this.tail = played.catch(() => undefined);
    return played;
  }

  close(): void {
    this.closed = true;
    this.release();
    this.stopPlaying?.();
  }

  private release(): void {
    const waiting = this.whenQuiet;
    this.whenQuiet = [];
    for (const resume of waiting) resume();
  }

  private async playNow(pcm: Int16Array): Promise<boolean> {
    while (this.speaking && !this.closed) await new Promise<void>((r) => this.whenQuiet.push(r));
    if (this.closed) return false;
    for (let at = 0; at < pcm.length; at += FRAME_SAMPLES) {
      this.sendPcm(pcm.subarray(at, at + FRAME_SAMPLES));
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(
        () => {
          this.stopPlaying = undefined;
          resolve(true);
        },
        (pcm.length / CLIP_SAMPLE_RATE) * 1000,
      );
      this.stopPlaying = () => {
        clearTimeout(timer);
        this.stopPlaying = undefined;
        resolve(false);
      };
    });
  }
}
