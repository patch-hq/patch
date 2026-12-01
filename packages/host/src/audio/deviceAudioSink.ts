// The one way reply audio reaches a voice device (spec/16 § Audio WSS).
//
// A device plays 48 kHz mono PCM16 out of a small buffer (about 3 s) and drops
// whatever arrives while it is full. Every engine produces reply audio faster
// than it plays: a text-to-speech request returns a sentence in a burst. So the
// host does not hand the device each chunk as it arrives. The sink:
//   - upsamples hosted 24 kHz audio to 48 kHz (hosted engines speak 24 kHz) and
//     brings its level up to near full scale, as the spec promises;
//   - cuts it into 40 ms frames and sends them no further ahead of playback than
//     `leadMs`, so the device's buffer never overflows;
//   - carries the `audio.tts_chunk` / `audio.tts_end` events in order with the
//     audio they describe, so the device never hears "the reply is over" while
//     the end of it is still waiting here;
//   - drops what it has not sent when the user speaks over the reply.

import { StreamingUpsampler48k } from './session.js';

const RATE = 48000;
const FRAME_SAMPLES = (RATE * 40) / 1000;
/** How far ahead of what the device has played the host sends. Well under its 3 s buffer. */
export const DEVICE_LEAD_MS = 1500;
/** Level reply audio is brought to (-0.9 dBFS). */
const TARGET_PEAK = 0.9 * 32767;
/** Never amplify more than this: pauses and room noise must not be pumped up. */
const MAX_GAIN = 6;
/** Peaks below this are silence or hiss, left alone. */
const FLOOR_PEAK = 300;

type Item = { kind: 'pcm'; pcm: Int16Array } | { kind: 'event'; send: () => void };

export interface DeviceAudioSinkOptions {
  /** Hand one frame of 48 kHz PCM to the device's connection. */
  sendBinary: (pcm: Int16Array) => void;
  /** Milliseconds, monotonic. */
  now?: () => number;
  leadMs?: number;
}

export class DeviceAudioSink {
  private readonly sendBinary: (pcm: Int16Array) => void;
  private readonly now: () => number;
  private readonly leadMs: number;
  private readonly upsampler = new StreamingUpsampler48k();
  private queue: Item[] = [];
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  /** Audio sent since `base`, in ms, and when the device started playing it. */
  private sentMs = 0;
  private base = 0;
  /** The gain the last chunk ended at; none before the first. */
  private gain: number | undefined;

  constructor(opts: DeviceAudioSinkOptions) {
    this.sendBinary = opts.sendBinary;
    this.now = opts.now ?? (() => performance.now());
    this.leadMs = opts.leadMs ?? DEVICE_LEAD_MS;
  }

  /** Hosted engines' audio: 24 kHz. */
  push24(pcm24: Int16Array): void {
    const up = this.upsampler.push(pcm24);
    if (up.length === 0) return;
    this.applyLevel(up);
    this.enqueue(up);
  }

  /** Audio that is already 48 kHz and at its level. */
  push48(pcm48: Int16Array): void {
    this.enqueue(pcm48);
  }

  /** An event that belongs after the audio queued so far. */
  event(send: () => void): void {
    if (this.stopped) return;
    this.queue.push({ kind: 'event', send });
    this.pump();
  }

  /** The user spoke over the reply: what has not been sent is dropped. */
  flush(): void {
    this.queue = [];
    this.gain = undefined;
    this.sentMs = 0;
    this.clearTimer();
  }

  /** The session is over and the connection with it: nothing more is sent. */
  stop(): void {
    this.stopped = true;
    this.flush();
  }

  /** Send everything still waiting now, for a connection about to close on purpose. */
  drain(): void {
    this.clearTimer();
    const rest = this.queue;
    this.queue = [];
    for (const item of rest) this.deliver(item);
  }

  private enqueue(pcm: Int16Array): void {
    if (this.stopped) return;
    for (let at = 0; at < pcm.length; at += FRAME_SAMPLES) {
      this.queue.push({ kind: 'pcm', pcm: pcm.subarray(at, at + FRAME_SAMPLES) });
    }
    this.pump();
  }

  /** Bring a chunk to the target level; the gain eases from the last chunk's across this one. */
  private applyLevel(pcm: Int16Array): void {
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]!));
    const want = peak < FLOOR_PEAK ? 1 : Math.min(MAX_GAIN, Math.max(1, TARGET_PEAK / peak));
    const from = this.gain ?? want;
    for (let i = 0; i < pcm.length; i++) {
      const g = from + ((want - from) * (i + 1)) / pcm.length;
      const v = Math.round(pcm[i]! * g);
      pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
    this.gain = want;
  }

  private deliver(item: Item): void {
    if (item.kind === 'event') item.send();
    else this.sendBinary(item.pcm);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pump(): void {
    this.timer = undefined;
    while (this.queue.length > 0 && !this.stopped) {
      const item = this.queue[0]!;
      if (item.kind === 'event') {
        this.queue.shift();
        item.send();
        continue;
      }
      const now = this.now();
      let ahead = this.sentMs - (now - this.base);
      if (ahead <= 0) {
        // The device has played everything sent, or nothing has been: a new clock.
        this.base = now;
        this.sentMs = 0;
        ahead = 0;
      }
      if (ahead >= this.leadMs) {
        this.timer = setTimeout(() => this.pump(), Math.ceil(ahead - this.leadMs) + 1);
        this.timer.unref();
        return;
      }
      this.queue.shift();
      this.sentMs += (item.pcm.length / RATE) * 1000;
      this.sendBinary(item.pcm);
    }
  }
}
