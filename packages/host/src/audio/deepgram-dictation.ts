// Dictation on the `deepgram` engine (spec/07 § Dictation engines).
//
// Every other dictation engine is request/response: the live words come from
// re-reading the whole recording so far, about once a second and rationed by
// the provider's request limit. Deepgram streams. The mic's PCM goes up one
// WebSocket as it arrives and the words come back as they are spoken, so the
// live text IS the transcript: on `audio.dictation_finish` the stream is
// flushed and its words are the final answer, with nothing transcribed again.
//
// Tidy-up (`voiceConfig.dictation.tidy`): Deepgram marks the end of each
// utterance (`speech_final`, after a short pause). That phrase's audio is cut
// from the session's own copy of the PCM, using Deepgram's own timestamps, and
// read once by Whisper. Whisper's text replaces the phrase in place while the
// user carries on talking, so by the time they stop only the last phrase is
// left to tidy.
//
// NO FALLBACK: a connection that cannot open or dies mid-dictation is
// `deepgram_unavailable`, and the surface says the dictation failed. A failed
// tidy-up is reported (`whisper_unavailable`) and the phrase keeps Deepgram's
// words, which are already the user's words.

import WebSocket from 'ws';
import { refusalFrom } from './providerRefusal.js';
import type { Logger } from 'pino';
import type { AudioEvent } from '@patch/wire/audio';
import { DictationRun, type DictationSession, type DictationStats } from './dictation.js';
import { DEEPGRAM_MODEL } from './hosted-stt.js';
import { readKey, type KeySource } from './keySource.js';
import { PhraseLedger } from './phrase-ledger.js';
import type { WhisperBackend } from './whisper.js';

const SAMPLE_RATE = 16000;
const DEEPGRAM_LISTEN_WSS = 'wss://api.deepgram.com/v1/listen';
/** Quiet this long ends an utterance (Deepgram `endpointing`), and starts its tidy-up. */
const ENDPOINTING_MS = 300;
/** A finish gives up when Deepgram has said nothing for this long... */
export const FINALIZE_TIMEOUT_MS = 3000;
/** ...or has not finished this long after the stop, however much it keeps saying. */
export const FINALIZE_MAX_MS = 5 * 60_000;

interface DeepgramResult {
  type: 'Results';
  start: number;
  duration: number;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: { alternatives?: Array<{ transcript?: string }> };
}

export interface DeepgramDictationDeps {
  logger: Logger;
  /** The surface resumes from `audio.dictation_confirmed`. */
  resumable?: boolean;
  apiKey: KeySource;
  sendAudio: (ev: AudioEvent) => void;
  /** The host's Whisper, for tidy-up. Undefined: tidy-up is off. */
  tidyWith?: WhisperBackend;
  /** Test seam: the WebSocket constructor and URL. */
  wsCtor?: typeof WebSocket;
  wsUrl?: string;
  /** Test seam: the finish deadlines. */
  finalizeQuietMs?: number;
  finalizeMaxMs?: number;
}

export class DeepgramDictationSession implements DictationSession {
  private readonly run: DictationRun;
  private readonly ledger: PhraseLedger;
  private ws: WebSocket | null = null;
  private open = false;
  private readonly pending: Buffer[] = [];
  private finalizeWaiter: (() => void) | null = null;
  private openWaiter: (() => void) | null = null;
  /** Restarts the quiet deadline of the wait in progress. */
  private progress: (() => void) | null = null;
  /** CloseStream has been sent: the close that follows is the end of the stream, not a failure. */
  private closing = false;
  /** Deepgram said it processed everything sent: its Metadata message, or a normal close after CloseStream. */
  private processedAll = false;

  constructor(
    sessionId: string,
    private readonly deps: DeepgramDictationDeps,
  ) {
    this.run = new DictationRun(
      sessionId,
      deps.logger,
      deps.sendAudio,
      {
        name: 'deepgram',
        code: 'deepgram_unavailable',
      },
      deps.resumable === true,
    );
    this.ledger = new PhraseLedger({
      run: this.run,
      tidyWith: deps.tidyWith,
      label: 'deepgram-dictation',
    });
  }

  start(): void {
    void this.connect().catch((err: Error) => this.fail(err.message));
  }

  private async connect(): Promise<void> {
    const key = await readKey(this.deps.apiKey);
    // Closed while the key was on its way.
    if (this.run.dead) return;
    if (key === undefined) {
      this.fail(
        'The account has no Deepgram key. Add it in Settings → Connected services.',
        'voice_key_missing',
      );
      return;
    }
    // Accepted: the mic is live from here, and audio is held until the stream
    // opens — the same 'listening' the host's own pipeline says on start.
    this.run.listening();
    const params = new URLSearchParams({
      model: DEEPGRAM_MODEL,
      language: 'en',
      encoding: 'linear16',
      sample_rate: String(SAMPLE_RATE),
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      endpointing: String(ENDPOINTING_MS),
    });
    const Ctor = this.deps.wsCtor ?? WebSocket;
    const ws = new Ctor(`${this.deps.wsUrl ?? DEEPGRAM_LISTEN_WSS}?${params.toString()}`, {
      headers: { Authorization: `Token ${key}` },
    });
    this.ws = ws;
    ws.on('open', () => {
      if (this.run.dead) {
        ws.close();
        return;
      }
      this.open = true;
      for (const b of this.pending.splice(0)) ws.send(b);
      this.openWaiter?.();
    });
    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) return;
      let msg: { type?: string };
      try {
        msg = JSON.parse(String(data)) as { type?: string };
      } catch (err) {
        this.fail(`unreadable message from Deepgram: ${(err as Error).message}`);
        return;
      }
      if (msg.type === 'Results') this.onResult(msg as DeepgramResult);
      else if (msg.type === 'Metadata' && this.closing) this.streamEnded(true);
    });
    ws.on('unexpected-response', (_req, res) => {
      this.fail(refusalFrom('Deepgram', res.statusCode ?? 0, '').message);
    });
    ws.on('error', (err: Error) => this.fail(`Deepgram connection failed: ${err.message}`));
    ws.on('close', (code: number, reason: Buffer) => {
      this.open = false;
      this.openWaiter?.();
      if (this.closing && code === 1000) {
        this.streamEnded(true);
        return;
      }
      this.finalizeWaiter?.();
      this.fail(
        `Deepgram closed the connection (${code}${reason.length ? `: ${String(reason)}` : ''})`,
      );
    });
  }

  onMicFrame(pcm: Int16Array): void {
    if (this.run.dead) return;
    this.run.meter(pcm);
    // COPY: the caller's buffer is reused.
    const copy = pcm.slice();
    this.ledger.keep(copy);
    const bytes = Buffer.from(copy.buffer, copy.byteOffset, copy.byteLength);
    if (this.open) this.ws!.send(bytes);
    else this.pending.push(bytes);
  }

  /**
   * The user has stopped: flush Deepgram, close the last phrase, wait for the
   * tidy-ups in flight, and answer with the whole dictation.
   */
  async finish(): Promise<void> {
    if (this.run.dead) return;
    // A quick dictation can end before the stream has opened: its audio is
    // held in `pending`, so wait for the stream rather than answer with nothing.
    if (!this.open) {
      await this.waitFor(
        (done) => (this.openWaiter = done),
        () => (this.openWaiter = null),
      );
      if (this.run.failed) return;
      if (!this.open) {
        this.fail('the connection to Deepgram did not open in time');
        return;
      }
    }
    // CloseStream is the documented end: Deepgram processes what it still holds, sends the last
    // results, then its Metadata and closes. A Finalize may go unanswered when little audio is left.
    await this.waitFor(
      (done) => {
        this.finalizeWaiter = done;
        this.closing = true;
        this.ws!.send(JSON.stringify({ type: 'CloseStream' }));
      },
      () => (this.finalizeWaiter = null),
    );
    if (this.run.failed) return;
    if (this.processedAll) this.run.answered(this.run.fed);
    // Anything Deepgram had not finalised by now is still what was heard.
    if (this.ledger.interim) {
      // The words run to the end of the audio. The phrase's stretch has to
      // cover them, or Whisper reads a cut that stops short of them and its
      // version of the phrase loses them.
      const end = this.ledger.streamEnd();
      const prev = this.ledger.last();
      const phrase = this.ledger.currentPhrase(prev ? prev.end : 0);
      phrase.pieces.push(this.ledger.interim);
      phrase.end = end;
      this.ledger.interim = '';
    }
    const last = this.ledger.last();
    if (last && !last.closed) this.ledger.closePhrase(last);
    await this.ledger.finish();
  }

  /**
   * Resolve when `arm`'s callback is called, or when Deepgram has been quiet for the quiet deadline,
   * or at the hard end. What Deepgram has answered for is told to the run, so a wait that ran out
   * is a final that does not cover the audio, and the run refuses it.
   */
  private waitFor(arm: (done: () => void) => void, disarm: () => void): Promise<void> {
    const quiet = this.deps.finalizeQuietMs ?? FINALIZE_TIMEOUT_MS;
    const hardEnd = Date.now() + (this.deps.finalizeMaxMs ?? FINALIZE_MAX_MS);
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const wait = (): void => {
        timer = setTimeout(done, Math.max(0, Math.min(quiet, hardEnd - Date.now())));
      };
      const done = (): void => {
        clearTimeout(timer);
        this.progress = null;
        disarm();
        resolve();
      };
      this.progress = (): void => {
        clearTimeout(timer);
        wait();
      };
      wait();
      arm(done);
    });
  }

  private onResult(r: DeepgramResult): void {
    this.progress?.();
    if (r.is_final) this.run.answered(Math.round((r.start + r.duration) * SAMPLE_RATE));
    const transcript = (r.channel?.alternatives?.[0]?.transcript ?? '').trim();
    if (r.is_final) {
      if (transcript) {
        const phrase = this.ledger.currentPhrase(r.start);
        phrase.pieces.push(transcript);
        phrase.end = r.start + r.duration;
      }
      this.ledger.interim = '';
      const phrase = this.ledger.last();
      if (r.speech_final && phrase && !phrase.closed) this.ledger.closePhrase(phrase);
    } else {
      this.ledger.interim = transcript;
    }
    this.ledger.emit();
  }

  private streamEnded(processedAll: boolean): void {
    this.processedAll ||= processedAll;
    this.finalizeWaiter?.();
  }

  private fail(
    message: string,
    code: 'deepgram_unavailable' | 'voice_key_missing' = 'deepgram_unavailable',
  ): void {
    const failed = this.run.fail(
      {
        type: 'audio.error',
        code,
        message: `Live dictation failed: ${message}`,
        sessionId: this.run.sessionId,
      },
      'deepgram-dictation',
    );
    if (!failed) return;
    this.finalizeWaiter?.();
    this.openWaiter?.();
  }

  close(): void {
    if (!this.run.end()) return;
    this.finalizeWaiter?.();
    const ws = this.ws;
    if (ws && this.open && !this.closing) {
      try {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      } catch {
        // already going; close below is the source of truth
      }
    }
    ws?.close();
  }

  stats(): DictationStats {
    return this.run.stats();
  }
}
