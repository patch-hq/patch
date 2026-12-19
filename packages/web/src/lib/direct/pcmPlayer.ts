// Plays a direct call's reply on this device: PCM16 pieces through Web Audio,
// one at a time, each stoppable for barge-in (spec/07 § Direct calls).
//
// A streamed piece plays through the call's adaptive jitter buffer, shared with
// the phone (`@patch/wire` jitter-buffer).

import { registerCallSink } from '../callAudio.js';
import {
  createJitterBuffer,
  type JitterBufferOptions,
  type PcmPlayback,
  type PcmStreamPlayer,
  type PreparedSpeech,
} from '@patch/wire/direct-call-runtime';

export interface PcmPlayer extends PcmStreamPlayer {
  prepare(pcm: Int16Array, sampleRate: number): PreparedSpeech;
  close(): void;
}

/** The rate every cloud voice answers in: the context runs at it, so chunks join sample for sample. */
const SPEECH_SAMPLE_RATE = 24_000;
export type PcmPlayerOptions = JitterBufferOptions;

export function createPcmPlayer(
  AudioCtx: typeof AudioContext = window.AudioContext,
  opts: PcmPlayerOptions = {},
): PcmPlayer {
  const ctx = new AudioCtx({ sampleRate: SPEECH_SAMPLE_RATE });
  const unregisterSink = registerCallSink(ctx);
  const buffer = createJitterBuffer(opts);
  return {
    prepare(pcm, sampleRate) {
      let node: AudioBufferSourceNode | null = null;
      let finish: (() => void) | null = null;
      let stopped = false;
      return {
        async play() {
          if (stopped) return;
          if (ctx.state === 'suspended') await ctx.resume();
          const buf = ctx.createBuffer(1, pcm.length, sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i]! / 32768;
          await new Promise<void>((resolve) => {
            finish = resolve;
            node = ctx.createBufferSource();
            node.buffer = buf;
            node.connect(ctx.destination);
            node.onended = () => resolve();
            node.start();
          });
        },
        stop() {
          stopped = true;
          try {
            node?.stop();
          } catch {
            // already ended
          }
          finish?.();
        },
      };
    },
    open(sampleRate) {
      // Each chunk is its own buffer, scheduled to start where the last one ends.
      const sources = new Set<AudioBufferSourceNode>();
      const piece = buffer.piece<AudioBuffer>();
      let at = 0;
      let stopped = false;
      let finished = false;
      let waiting: (() => void) | null = null;
      const resumed = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
      const settle = (): void => {
        if (sources.size === 0 && finished) waiting?.();
      };
      const schedule = (buf: AudioBuffer): void => {
        const node = ctx.createBufferSource();
        node.buffer = buf;
        node.connect(ctx.destination);
        node.onended = () => {
          sources.delete(node);
          settle();
        };
        // After a dry spell the next chunk starts now, not in the past.
        at = Math.max(at, ctx.currentTime);
        node.start(at);
        at += buf.duration;
        sources.add(node);
      };
      const playback: PcmPlayback = {
        write(pcm) {
          if (stopped || pcm.length === 0) return;
          const buf = ctx.createBuffer(1, pcm.length, sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i]! / 32768;
          for (const b of piece.push(buf, buf.duration, ctx.currentTime)) schedule(b);
        },
        async finish() {
          await resumed;
          finished = true;
          if (stopped) return;
          // The whole piece is in: whatever is held plays now.
          for (const b of piece.finish(ctx.currentTime)) schedule(b);
          if (sources.size === 0) return;
          await new Promise<void>((resolve) => {
            waiting = resolve;
          });
        },
        stop() {
          stopped = true;
          for (const n of sources) {
            try {
              n.stop();
            } catch {
              // already ended
            }
          }
          sources.clear();
          waiting?.();
        },
      };
      return playback;
    },
    close() {
      unregisterSink();
      void ctx.close().catch(() => {});
    },
  };
}
