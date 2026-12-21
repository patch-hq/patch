// A dictation is not a call: the surface streams its microphone up, watches the
// words appear, and ends it with `audio.dictation_finish`. The streaming
// engines (Deepgram, ElevenLabs Scribe, the host's own model) each implement
// `DictationSession`; what they share lives in `DictationRun`.

import type { Logger } from 'pino';
import type { AudioEvent } from '@patch/wire/audio';

const SAMPLE_RATE = 16000;

export type AudioErrorEvent = Extract<AudioEvent, { type: 'audio.error' }>;

export interface DictationStats {
  micFrames: number;
  micSeconds: number;
  micPeakDbfs: number;
}

export interface DictationSession {
  /** The surface's `audio.session_start` was accepted: open the engine. */
  start(): void;
  /** One mic PCM frame (16 kHz mono). The buffer is reused by the caller after this returns. */
  onMicFrame(pcm: Int16Array): void;
  /** The user has stopped: answer with `audio.transcript_final`. */
  finish(): Promise<void>;
  close(): void;
  stats(): DictationStats;
}

export class DictationRun {
  private ended = false;
  private broken = false;
  private lastSent = '';
  private frames = 0;
  private samples = 0;
  private peak = 0;

  constructor(
    readonly sessionId: string,
    readonly logger: Logger,
    readonly sendAudio: (ev: AudioEvent) => void,
  ) {}

  /** Closed or failed: nothing more may be sent. */
  get dead(): boolean {
    return this.ended || this.broken;
  }

  get failed(): boolean {
    return this.broken;
  }

  /** The session is over. False when it already was. */
  end(): boolean {
    if (this.ended) return false;
    this.ended = true;
    return true;
  }

  listening(): void {
    this.sendAudio({ type: 'audio.state', sessionId: this.sessionId, state: 'listening' });
  }

  meter(pcm: Int16Array): void {
    this.frames += 1;
    this.samples += pcm.length;
    for (let i = 0; i < pcm.length; i++) {
      const a = Math.abs(pcm[i]!);
      if (a > this.peak) this.peak = a;
    }
  }

  /** The words so far; a repeat of what the surface already has is not sent. */
  partial(text: string): void {
    if (this.dead || text === this.lastSent) return;
    this.lastSent = text;
    this.sendAudio({ type: 'audio.transcript_partial', sessionId: this.sessionId, text });
  }

  final(text: string): void {
    this.sendAudio({ type: 'audio.transcript_final', sessionId: this.sessionId, text });
  }

  /** The dictation has failed, once: logged and reported. False when it was already over. */
  fail(error: AudioErrorEvent, logMessage: string): boolean {
    if (this.dead) return false;
    this.broken = true;
    this.logger.error({ sessionId: this.sessionId, err: error.message }, logMessage);
    this.sendAudio(error);
    return true;
  }

  stats(): DictationStats {
    return {
      micFrames: this.frames,
      micSeconds: this.samples / SAMPLE_RATE,
      micPeakDbfs: this.peak === 0 ? -Infinity : 20 * Math.log10(this.peak / 32768),
    };
  }
}
