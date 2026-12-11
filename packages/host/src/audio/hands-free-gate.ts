// The hands-free gate (spec/07 § Session modes): the one place that decides
// whether something the mic heard is a turn, for every voice engine.
//
// Hands-free keeps the mic open and answers only what is addressed to Patch.
// The providers cannot all be told "transcribe but do not answer" (Gemini Live
// and ElevenLabs answer any audio they get), so the decision is made before
// anything reaches the engine, the same way for each:
//
//   mic → Silero speech probabilities → the utterance segmenter a direct call
//         uses; at each pause Smart Turn says whether the speaker has finished
//       → transcription → `isAddressed`
//       → addressed: handed on as a turn (the words, as a user turn)
//       → not addressed: reported as heard-but-not-sent and dropped
//
// Speech that starts while Patch is speaking stops the reply (`interrupt`), as
// it does on a call. The audio of an utterance never reaches the provider. A
// transcription or Smart Turn failure is reported, never treated as either
// answer (NO SILENT FALLBACK).

import type { Vad } from './vad.js';
import type { WhisperBackend } from './whisper.js';
import type { TurnDetector } from './smartTurn.js';
import type { FollowUpWindow } from './follow-up.js';
import { DEFAULT_ADDRESS_WORD, isAddressed } from '@patch/wire/audio';
import { SILERO_WINDOW, SILERO_WINDOW_MS } from '@patch/wire/silero-vad';
import { TURN_COMPLETE } from '@patch/wire/smart-turn';
import { createVadSegmenter, type Utterance, type VadSegmenter } from '@patch/wire/vad-segmenter';

export interface HandsFreeGateDeps {
  /** Silero: one speech probability per 512-sample window of the mic. */
  vad: Vad;
  transcriber: WhisperBackend;
  /** Smart Turn, asked each time Silero reports speech has stopped. */
  turnDetector: () => Promise<TurnDetector>;
  /** Smart Turn's probability at or above which the speaker has finished; undefined is its default. */
  turnComplete: () => number | undefined;
  /** Silero's speech threshold and the shortest real speech (`directCallVadThreshold`, `directCallMinSpeechMs`). */
  vadThreshold: () => number | undefined;
  minSpeechMs: () => number | undefined;
  /** The account's address word; undefined uses the default. */
  addressWord: () => string | undefined;
  /** The follow-up window (kept by the caller from Patch's state), shared with the surface's countdown. */
  followUp: FollowUpWindow;
  /** Whether Patch is speaking right now. */
  isSpeaking: () => boolean;
  /** Speech began while Patch was speaking: stop the reply. */
  interrupt: () => void;
  /** The user is speaking (`true`), or what they said has been judged and is not a turn (`false`). */
  hearing: (on: boolean) => void;
  /** An addressed utterance, as the words heard: a turn. */
  addressed: (text: string) => void;
  /** An utterance that was heard and is not for Patch. */
  unaddressed: (text: string) => void;
  /** An utterance that could not be judged. */
  onError: (err: Error) => void;
}

export class HandsFreeGate {
  private readonly d: HandsFreeGateDeps;
  private readonly segmenter: VadSegmenter;
  private carry = new Int16Array(0);
  private chain: Promise<void> = Promise.resolve();
  private pending = new Set<Promise<void>>();
  private closed = false;

  constructor(deps: HandsFreeGateDeps) {
    this.d = deps;
    const vadThreshold = deps.vadThreshold();
    const minSpeechMs = deps.minSpeechMs();
    this.segmenter = createVadSegmenter({
      ...(vadThreshold !== undefined ? { threshold: vadThreshold } : {}),
      ...(minSpeechMs !== undefined ? { minSpeechMs } : {}),
      onPause: (pcm, seq) => this.track(this.ask(pcm, seq)),
    });
  }

  /** Feed one 16 kHz mic frame. Frames are processed in order, one at a time. */
  feed(pcm: Int16Array): Promise<void> {
    // The frame may be a view of a buffer the caller reuses.
    let buf = pcm.slice();
    if (this.carry.length > 0) {
      const joined = new Int16Array(this.carry.length + buf.length);
      joined.set(this.carry, 0);
      joined.set(buf, this.carry.length);
      buf = joined;
    }
    const windows: Int16Array[] = [];
    let at = 0;
    for (; at + SILERO_WINDOW <= buf.length; at += SILERO_WINDOW)
      windows.push(buf.slice(at, at + SILERO_WINDOW));
    this.carry = buf.slice(at);
    const run = this.chain.then(async () => {
      for (const w of windows) await this.step(w);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Wait for the utterances being judged, then release the VAD. */
  async close(): Promise<void> {
    await this.chain;
    await Promise.all([...this.pending]);
    this.closed = true;
    await this.d.vad.close();
  }

  private track(p: Promise<void>): void {
    const tracked = p.finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
  }

  private async step(window: Int16Array): Promise<void> {
    const speaking = this.d.isSpeaking();
    const { prob } = await this.d.vad.feed(window, SILERO_WINDOW_MS);
    const was = this.segmenter.speaking;
    this.segmenter.push(window, prob);
    if (!was && this.segmenter.speaking) {
      // Barge-in, exactly as on a call: speech over a reply stops it.
      if (speaking) this.d.interrupt();
      this.d.hearing(true);
    }
  }

  /** Silero reports speech has stopped: Smart Turn says whether the speaker has finished. */
  private async ask(pcm: Int16Array, seq: number): Promise<void> {
    let p: number;
    try {
      p = await (await this.d.turnDetector()).probability(pcm);
    } catch (err) {
      this.d.onError(err as Error);
      return;
    }
    if (this.closed || p < (this.d.turnComplete() ?? TURN_COMPLETE)) return;
    const utterance = this.segmenter.cut(seq);
    if (utterance) await this.judge(utterance);
  }

  private async judge(utterance: Utterance): Promise<void> {
    let text: string;
    try {
      text = (await this.d.transcriber.transcribe(utterance.pcm)).trim();
    } catch (err) {
      this.d.hearing(false);
      this.d.onError(err as Error);
      return;
    }
    // Nothing intelligible heard: noise, not an utterance to report or answer.
    if (text.length === 0) {
      this.d.hearing(false);
      return;
    }
    if (
      isAddressed(
        text,
        this.d.addressWord() ?? DEFAULT_ADDRESS_WORD,
        this.d.followUp.sinceSpoke(),
        this.d.followUp.ms,
      )
    ) {
      this.d.addressed(text);
    } else {
      this.d.hearing(false);
      this.d.unaddressed(text);
    }
  }
}
