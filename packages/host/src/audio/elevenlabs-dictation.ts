// Dictation on the `elevenlabs` engine (spec/07 § Dictation engines).
//
// Like the deepgram engine, the mic's PCM streams up one WebSocket as it
// arrives and the words come back as they are spoken, so the live text IS the
// transcript: on `audio.dictation_finish` the stream is asked to commit what it
// still holds and its words are the final answer. The `tidy` setting does not
// apply here: Scribe's words are not re-read by Whisper.
//
// NO FALLBACK: a connection that cannot open, a provider error or a quota
// failure is `elevenlabs_unavailable`, and the surface says the dictation
// failed.

import type WebSocket from 'ws';
import type { Logger } from 'pino';
import type { AudioEvent } from '@patch/wire/audio';
import { DictationRun, type DictationSession, type DictationStats } from './dictation.js';
import { ProviderLimitError, audioErrorFor, providerLimitFrom } from './providerLimits.js';
import { ScribeRealtimeStream } from './elevenlabs-stt.js';
import type { KeySource } from './keySource.js';
/**
 * Restarts in a row without a stream doing real work. A long dictation crosses
 * Scribe's own session limit any number of times, so only a stream that keeps
 * dying without carrying audio counts against this. "Real work" is mic audio
 * actually sent: a stream that merely stayed open (a surface that has gone
 * sends none) is not healthy, or the loop never ends.
 */
const MAX_RESTARTS = 3;
const MIN_HEALTHY_AUDIO_SECONDS = 2;

export interface ElevenLabsDictationDeps {
  logger: Logger;
  apiKey: KeySource;
  sendAudio: (ev: AudioEvent) => void;
  /** The dictation has failed for good: end the session and release its surface. */
  endSession?: (message: string) => void;
  /** Test seam: the WebSocket constructor and URL. */
  wsCtor?: typeof WebSocket;
  wsUrl?: string;
  /** Test seam: the commit deadlines. */
  commitQuietMs?: number;
  commitMaxMs?: number;
}

export class ElevenLabsDictationSession implements DictationSession {
  private readonly run: DictationRun;
  private stream: ScribeRealtimeStream | null = null;
  /** Words from streams Scribe has ended; the live stream's words follow them. */
  private carried = '';
  private restarts = 0;

  constructor(
    sessionId: string,
    private readonly deps: ElevenLabsDictationDeps,
  ) {
    this.run = new DictationRun(sessionId, deps.logger, deps.sendAudio, {
      name: 'elevenlabs',
      code: 'elevenlabs_unavailable',
    });
  }

  start(): void {
    // Accepted: the mic is live from here, and audio is held until the stream opens.
    this.run.listening();
    this.openStream([]);
  }

  private openStream(unsent: Int16Array[]): void {
    const stream = new ScribeRealtimeStream(
      {
        apiKey: this.deps.apiKey,
        logger: this.deps.logger,
        ...(this.deps.wsCtor ? { wsCtor: this.deps.wsCtor } : {}),
        ...(this.deps.wsUrl ? { wsUrl: this.deps.wsUrl } : {}),
        ...(this.deps.commitQuietMs !== undefined
          ? { commitQuietMs: this.deps.commitQuietMs }
          : {}),
        ...(this.deps.commitMaxMs !== undefined ? { commitMaxMs: this.deps.commitMaxMs } : {}),
      },
      {
        onText: (text) => {
          if (stream === this.stream) this.run.partial(this.joined(text));
        },
        onError: (m, restartable, keyMissing) => {
          if (stream !== this.stream) return;
          if (restartable && this.restarts < MAX_RESTARTS) this.restart(stream, m);
          else this.fail(m, keyMissing);
        },
      },
    );
    this.stream = stream;
    stream.start();
    for (const pcm of unsent) stream.push(pcm);
  }

  /** Scribe ended the session itself: keep its words, open a new one, resend what it never got. */
  private restart(old: ScribeRealtimeStream, reason: string): void {
    this.restarts = old.audioSeconds >= MIN_HEALTHY_AUDIO_SECONDS ? 1 : this.restarts + 1;
    this.deps.logger.warn(
      { reason, restarts: this.restarts },
      'scribe dictation: restarting stream',
    );
    this.carried = this.joined(old.text());
    this.openStream(old.takeUnsent());
    // The words so far stay on screen while the new stream starts.
    this.run.partial(this.carried);
  }

  private joined(text: string): string {
    return [this.carried, text].filter((p) => p.length > 0).join(' ');
  }

  onMicFrame(pcm: Int16Array): void {
    if (this.run.dead || !this.stream) return;
    this.run.meter(pcm);
    this.stream.push(pcm);
  }

  /** The user has stopped: commit what Scribe still holds and answer with the whole dictation. */
  async finish(): Promise<void> {
    if (this.run.dead || !this.stream) return;
    // A restart during the commit swaps the stream; commit the new one too.
    let committed: ScribeRealtimeStream;
    let acknowledged: boolean;
    do {
      committed = this.stream;
      acknowledged = await committed.commit();
      if (this.run.dead) return;
    } while (committed !== this.stream);
    if (acknowledged) this.run.answered(this.run.fed);
    this.run.final(this.joined(this.stream.text()));
  }

  private fail(message: string, keyMissing = false): void {
    const limit = providerLimitFrom('elevenlabs', { text: message });
    const failed = this.run.fail(
      audioErrorFor(
        limit ? new ProviderLimitError(limit) : undefined,
        keyMissing ? 'voice_key_missing' : 'elevenlabs_unavailable',
        `Live dictation failed: ${message}`,
        this.run.sessionId,
      ),
      'scribe dictation: failed, ending session',
    );
    if (!failed) return;
    this.stream?.close();
    this.deps.endSession?.(`Live dictation failed: ${message}`);
  }

  close(): void {
    if (!this.run.end()) return;
    this.stream?.close();
  }

  stats(): DictationStats {
    return this.run.stats();
  }
}
