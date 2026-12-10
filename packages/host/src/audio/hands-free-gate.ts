// The hands-free gate (spec/07 § Session modes): the one place that decides
// whether something the mic heard is a turn, for every voice engine.
//
// Hands-free keeps the mic open and answers only what is addressed to Patch.
// The providers cannot all be told "transcribe but do not answer" (Gemini Live
// and ElevenLabs answer any audio they get), so the decision is made before
// anything reaches the engine, the same way for each:
//
//   mic → Silero VAD cuts an utterance → transcription → `isAddressed`
//       → addressed: handed on as a turn (the words, as a user turn)
//       → not addressed: reported as heard-but-not-sent and dropped
//
// The audio of an utterance never reaches the provider. A transcription failure
// is reported, never treated as either answer (NO SILENT FALLBACK).

import { DEFAULT_VAD_CONFIG, type Vad } from './vad.js';
import type { WhisperBackend } from './whisper.js';
import { DEFAULT_ADDRESS_WORD, isAddressed } from '@patch/wire/audio';

const frameMs = (samples: number): number => (samples / 16000) * 1000;

/** Audio kept from before the VAD fires, so the first word is not clipped. */
const PREROLL_MS = 400;

/**
 * Silence that ends an utterance. People pause mid-sentence ("patch … what is
 * running"); ending on the VAD's own short hangover would judge the first
 * fragment alone.
 */
export const HANDS_FREE_END_SILENCE_MS = 1800;

/** An utterance this long with no end is cut off rather than held for ever. */
const MAX_UTTERANCE_MS = 60_000;

export interface HandsFreeGateDeps {
  vad: Vad;
  transcriber: WhisperBackend;
  /** The account's address word; undefined uses the default. */
  addressWord: () => string | undefined;
  /** The follow-up window in ms; 0 is off. */
  followUpMs: () => number;
  /** Whether Patch is speaking right now. */
  isSpeaking: () => boolean;
  /** An addressed utterance, as the words heard: a turn. */
  addressed: (text: string) => void;
  /** An utterance that was heard and is not for Patch. */
  unaddressed: (text: string) => void;
  /** An utterance that could not be judged. */
  onError: (err: Error) => void;
  now?: () => number;
}

export class HandsFreeGate {
  private readonly d: HandsFreeGateDeps;
  private readonly now: () => number;
  private preroll: Int16Array[] = [];
  private prerollMs = 0;
  private inSpeech = false;
  private held: Int16Array[] = [];
  private heldMs = 0;
  private silentMs = 0;
  private lastSpokeAt: number | undefined;
  private chain: Promise<void> = Promise.resolve();
  private pending = new Set<Promise<void>>();

  constructor(deps: HandsFreeGateDeps) {
    this.d = deps;
    this.now = deps.now ?? Date.now;
  }

  /** Feed one 16 kHz mic frame. Frames are processed in order, one at a time. */
  feed(pcm: Int16Array): Promise<void> {
    // The frame may be a view of a buffer the caller reuses.
    const copy = pcm.slice();
    const run = this.chain.then(() => this.step(copy));
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Wait for the utterances being judged, then release the VAD. */
  async close(): Promise<void> {
    await this.chain;
    await Promise.all([...this.pending]);
    await this.d.vad.close();
  }

  /** Whether the follow-up window is open: Patch is speaking, or spoke within it. */
  private msSinceSpoke(): number | undefined {
    if (this.d.isSpeaking()) return 0;
    return this.lastSpokeAt === undefined ? undefined : this.now() - this.lastSpokeAt;
  }

  private async step(frame: Int16Array): Promise<void> {
    if (this.d.isSpeaking()) this.lastSpokeAt = this.now();
    const ms = frameMs(frame.length);
    const r = await this.d.vad.feed(frame, ms);
    if (r.event === 'utterance_start') {
      if (this.inSpeech) {
        // Speech resumed inside the end-of-utterance silence: same utterance.
        this.silentMs = 0;
      } else {
        this.inSpeech = true;
        this.silentMs = 0;
        this.held = [...this.preroll];
        this.heldMs = this.prerollMs;
        this.preroll = [];
        this.prerollMs = 0;
      }
    }
    if (!this.inSpeech) {
      this.preroll.push(frame);
      this.prerollMs += ms;
      while (this.prerollMs - frameMs(this.preroll[0]?.length ?? 0) >= PREROLL_MS) {
        this.prerollMs -= frameMs(this.preroll.shift()!.length);
      }
      return;
    }
    this.held.push(frame);
    this.heldMs += ms;
    // The VAD reports silence after its own hangover; wait out the rest of the
    // end silence before closing. Speech coming back resets the count.
    if (r.state === 'silence' && r.event !== 'utterance_start') this.silentMs += ms;
    if (
      this.silentMs >= HANDS_FREE_END_SILENCE_MS - DEFAULT_VAD_CONFIG.silenceHangoverMs ||
      this.heldMs >= MAX_UTTERANCE_MS
    ) {
      const clip = this.held;
      this.held = [];
      this.inSpeech = false;
      this.silentMs = 0;
      this.heldMs = 0;
      const judging = this.judge(clip).finally(() => this.pending.delete(judging));
      this.pending.add(judging);
    }
  }

  private async judge(clip: Int16Array[]): Promise<void> {
    const pcm = new Int16Array(clip.reduce((n, f) => n + f.length, 0));
    let at = 0;
    for (const f of clip) {
      pcm.set(f, at);
      at += f.length;
    }
    let text: string;
    try {
      text = (await this.d.transcriber.transcribe(pcm)).trim();
    } catch (err) {
      this.d.onError(err as Error);
      return;
    }
    // Nothing intelligible heard: noise, not an utterance to report or answer.
    if (text.length === 0) return;
    if (
      isAddressed(
        text,
        this.d.addressWord() ?? DEFAULT_ADDRESS_WORD,
        this.msSinceSpoke(),
        this.d.followUpMs(),
      )
    ) {
      this.d.addressed(text);
    } else {
      this.d.unaddressed(text);
    }
  }
}
