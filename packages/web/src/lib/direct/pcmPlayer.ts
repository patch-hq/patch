// Plays a direct call's reply on this device: PCM16 pieces through Web Audio,
// one at a time, each stoppable for barge-in (spec/07 § Direct calls).

import type { PcmPlayback, PcmStreamPlayer, PreparedSpeech } from '@patch/wire/direct-call-runtime';

export interface PcmPlayer extends PcmStreamPlayer {
  prepare(pcm: Int16Array, sampleRate: number): PreparedSpeech;
  close(): void;
}

export function createPcmPlayer(AudioCtx: typeof AudioContext = window.AudioContext): PcmPlayer {
  const ctx = new AudioCtx();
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
      let at = 0;
      let stopped = false;
      let finished = false;
      let waiting: (() => void) | null = null;
      const resumed = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
      const settle = (): void => {
        if (sources.size === 0 && finished) waiting?.();
      };
      const playback: PcmPlayback = {
        write(pcm) {
          if (stopped || pcm.length === 0) return;
          const buf = ctx.createBuffer(1, pcm.length, sampleRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i]! / 32768;
          const node = ctx.createBufferSource();
          node.buffer = buf;
          node.connect(ctx.destination);
          node.onended = () => {
            sources.delete(node);
            settle();
          };
          // Behind the clock means the audio ran dry: pick up again from now.
          at = Math.max(at, ctx.currentTime);
          node.start(at);
          at += buf.duration;
          sources.add(node);
        },
        async finish() {
          await resumed;
          finished = true;
          if (stopped || sources.size === 0) return;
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
      void ctx.close().catch(() => {});
    },
  };
}
