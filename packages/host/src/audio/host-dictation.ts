// Dictation on the `host` engine (spec/07 § Dictation engines).
//
// Two models, each doing the job it is good at, neither re-reading audio for
// the live words:
//   - a streaming recogniser (parakeet-live.ts) takes each chunk of the mic
//     once and keeps its state, so the words appear as they are spoken;
//   - when the speaker pauses, the phrase just finished is cut from the
//     session's own copy of the PCM and read once by the host's accurate
//     offline transcriber (Parakeet TDT), and that version replaces the live
//     words in place.
// The final is those accurate passes joined. Stopping flushes the streaming
// recogniser and waits only for the last phrase's pass, so it can never be
// worse than the preview the user was looking at.
//
// NO FALLBACK: a streaming model that will not load or dies is
// `whisper_unavailable` (the host's own transcriber) and the dictation fails. A failed accurate pass is
// reported the same way and that phrase keeps its live words.

import type { Logger } from 'pino';
import type { AudioEvent } from '@patch/wire/audio';
import { DictationRun, type DictationSession, type DictationStats } from './dictation.js';
import type { LiveEvent, LiveRecognizer, LiveStream } from './parakeet-live.js';
import { PhraseLedger } from './phrase-ledger.js';
import type { WhisperBackend } from './whisper.js';

const SAMPLE_RATE = 16000;
/** How long a finish waits for the streaming recogniser to hand over its last words. */
export const HOST_FINISH_TIMEOUT_MS = 10_000;

export interface HostDictationDeps {
  logger: Logger;
  /** The surface resumes from `audio.dictation_confirmed`. */
  resumable?: boolean;
  sendAudio: (ev: AudioEvent) => void;
  live: LiveRecognizer;
  /** The host's accurate transcriber, read once per finished phrase. */
  accurate: WhisperBackend;
}

export class HostDictationSession implements DictationSession {
  private readonly run: DictationRun;
  private readonly ledger: PhraseLedger;
  private stream: LiveStream | null = null;

  constructor(
    sessionId: string,
    private readonly deps: HostDictationDeps,
  ) {
    this.run = new DictationRun(
      sessionId,
      deps.logger,
      deps.sendAudio,
      {
        name: 'host',
        code: 'local_unavailable',
      },
      deps.resumable === true,
    );
    this.ledger = new PhraseLedger({
      run: this.run,
      tidyWith: deps.accurate,
      label: 'host-dictation',
    });
  }

  start(): void {
    this.run.listening();
    this.stream = this.deps.live.open((ev) => this.onLive(ev));
  }

  onMicFrame(pcm: Int16Array): void {
    if (this.run.dead || !this.stream) return;
    this.run.meter(pcm);
    // COPY: the caller's buffer is reused.
    const copy = pcm.slice();
    this.ledger.keep(copy);
    this.stream.accept(copy);
  }

  /** Flush the streaming recogniser, wait for the last phrase's accurate read, answer with the whole dictation. */
  async finish(): Promise<void> {
    if (this.run.dead || !this.stream) return;
    const timeout = new Promise<'timeout'>((r) =>
      setTimeout(() => r('timeout'), HOST_FINISH_TIMEOUT_MS),
    );
    const outcome = await Promise.race([this.stream.finish().then(() => 'done' as const), timeout]);
    if (this.run.failed) return;
    if (outcome === 'timeout') {
      this.fail('the streaming recogniser did not finish in time');
      return;
    }
    this.run.answered(this.run.fed);
    this.ledger.interim = '';
    await this.ledger.finish();
  }

  private onLive(ev: LiveEvent): void {
    if (this.run.dead) return;
    if (ev.type === 'error') {
      this.fail(ev.message);
      return;
    }
    if (ev.type === 'text') {
      this.ledger.interim = ev.text;
      this.ledger.emit();
      return;
    }
    const phrase = this.ledger.currentPhrase(ev.startSample / SAMPLE_RATE);
    phrase.pieces.push(ev.text);
    phrase.end = ev.endSample / SAMPLE_RATE;
    this.ledger.interim = '';
    this.ledger.closePhrase(phrase);
    this.ledger.emit();
  }

  private fail(message: string): void {
    this.run.fail(
      {
        type: 'audio.error',
        code: 'local_unavailable',
        message: `Live dictation failed: ${message}`,
        sessionId: this.run.sessionId,
      },
      'host-dictation',
    );
  }

  close(): void {
    if (!this.run.end()) return;
    this.stream?.close();
    this.stream = null;
  }

  stats(): DictationStats {
    return this.run.stats();
  }
}
