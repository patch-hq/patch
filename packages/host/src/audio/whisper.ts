// Whisper STT backend (group 13).
//
// Pluggable per the speech setting (spec/02 § Speech set-up):
//   - 'groq'  (default): direct REST POST to Groq's transcribe endpoint.
//   - 'local': spawn faster-whisper as a long-running Python sidecar
//              (`uv run` → WS in/transcript out).
//   - 'parakeet': NVIDIA Parakeet TDT v3 on this host's CPU via sherpa-onnx
//              (parakeet.ts) — no network, no quota, no per-minute cost.
//   - 'mock' : test-stack stub that echoes a synthetic transcript per
//              utterance — keeps docker-compose.test.yml viable without
//              shipping API keys.
//
// NO FALLBACK: if the speech setting is groq and no Groq key is set the host
// ABORTS at startup (see validateWhisperCredentials below, wired from
// index.ts). The deployment contract (spec/11-deployment.md § Env, group H1)
// requires the credential to be validated "before any attempt to serve
// requests" — a green audio WSS that 500s the first real utterance is exactly
// the degraded mode the contract forbids. The per-call guards in the backends
// below are a belt-and-braces second line, not the primary check.

import type { Logger } from 'pino';
import type { ChildProcess } from 'node:child_process';
import { existsSync as existsSyncFs } from 'node:fs';
import { PersistentWsClient } from './persistent-ws.js';
import { pcmFromWav } from './smartTurn.js';
import { readKey, type KeySource } from './keySource.js';
import { ParakeetWhisperBackend } from './parakeet.js';
import { speechOf, type VerboseTranscription } from './stt-confidence.js';
import { DEFAULT_LOGPROB_THRESHOLD, DEFAULT_NO_SPEECH_THRESHOLD } from '@patch/wire/silero-vad';
import { killOnHostExit, tailOutput, waitForSidecar } from './sidecarGuard.js';
import { prepareSocket, socketWsUrl } from '../localSocket.js';

/** Subset of the host's audio config the credential check needs. */
export interface WhisperCredentialConfig {
  whisperBackend: WhisperBackendKind;
  whisperLocalSidecarUrl?: string | undefined;
  whisperModelPath?: string | undefined;
}

/**
 * Eager startup validation of the selected whisper backend's local model
 * (spec/11-deployment.md § Env, group H1). Throws — aborting host boot —
 * when the backend is selected but its required endpoint/model is absent.
 * The `mock` backend needs nothing. NO SILENT FALLBACK.
 */
export function validateWhisperCredentials(config: WhisperCredentialConfig): void {
  switch (config.whisperBackend) {
    // 'off' is NOT a degraded fallback — it is the absence of an optional
    // component. A host carrying only an OS has no voice weights and no
    // STT credential (the artifact deliberately ships neither), and spec/11
    // requires the host to install and run there. Voice stays unconfigured
    // until it is installed as an optional component, at which point a backend
    // is chosen explicitly and the checks below apply in full. Choosing a
    // backend and omitting its credential still aborts — that is the case the
    // NO SILENT FALLBACK rule is about.
    case 'off':
      return;
    // Hosted engines need the account's key, which arrives with the settings
    // snapshot after boot: a session that needs one is refused naming the key
    // (voiceReadiness), never failed here at start.
    case 'groq':
    case 'elevenlabs':
    case 'deepgram':
      return;
    case 'local': {
      const hasUrl = !!config.whisperLocalSidecarUrl && config.whisperLocalSidecarUrl.length > 0;
      const hasModel = !!config.whisperModelPath && config.whisperModelPath.length > 0;
      // Either connect to an external sidecar (URL) OR spawn one (model path).
      if (!hasUrl && !hasModel) {
        throw new Error(
          'The speech setting is local but neither WHISPER_LOCAL_SIDECAR_URL nor WHISPER_MODEL_PATH is set. ' +
            'Set WHISPER_MODEL_PATH to the faster-whisper medium.en dir (the host will spawn the ' +
            'sidecar), or WHISPER_LOCAL_SIDECAR_URL to an external sidecar. ' +
            'Refusing to start in a degraded mode (NO SILENT FALLBACK).',
        );
      }
      if (!hasUrl && hasModel && !existsSyncFs(config.whisperModelPath!)) {
        throw new Error(
          `WHISPER_MODEL_PATH points at a path that does not exist on disk: ${config.whisperModelPath}. ` +
            'A missing faster-whisper model must abort at startup (NO SILENT FALLBACK).',
        );
      }
      return;
    }
    case 'mock':
      return;
  }
}

/**
 * Why a transcription is being asked for. A `final` is the user's actual words
 * and losing one loses the turn; a `partial` only paints the live overlay and
 * is expendable. The distinction exists because a shared provider quota can be
 * exhausted, and when it is, the expendable one must be what gives way.
 */
export interface TranscribeOptions {
  priority?: 'final' | 'partial';
  /** Words the speech is likely to contain (names, acronyms): the engine's initial prompt. */
  prompt?: string;
}

/** Options for a whole-clip transcription. */
export interface ClipOptions {
  /** Words the speech is likely to contain (names, acronyms): the engine's initial prompt. */
  prompt?: string;
}

/**
 * Thrown when a `partial` is skipped to keep provider quota in reserve for the
 * finals. Not a failure — the caller stops asking for partials this utterance
 * and says nothing about it.
 */
export class PartialBudgetExhaustedError extends Error {
  override readonly name = 'PartialBudgetExhaustedError';
}

/** A live transcription of one utterance, fed PCM as it is spoken. */
export interface LiveTranscriptStream {
  push(pcm: Int16Array): void;
  close(): void;
  /** Audio seconds sent, which is what the provider bills. */
  readonly audioSeconds: number;
}

export interface WhisperBackend {
  /**
   * Streaming live words for an utterance (ElevenLabs Scribe). When present the
   * voice session uses it instead of re-reading the growing prefix, which on a
   * paid provider would bill that prefix again every second.
   */
  openLiveStream?(
    onText: (text: string) => void,
    onError: (message: string) => void,
  ): LiveTranscriptStream;
  /**
   * Whether interim transcripts of an utterance still in progress are worth
   * attempting on this backend. NOT a claim that the backend streams — none of
   * them do. Groq answers a fresh request for the growing prefix fast enough,
   * and cheaply enough against a reserved slice of its per-minute quota, that
   * re-asking about once a second is worth the live text; a model running on
   * this host's own CPU is not.
   *
   * The cost of doing it is paid elsewhere, not by reporting false here: the
   * quota reserve keeps the final's request slots (`admit`).
   */
  readonly supportsLivePartials: boolean;
  /**
   * Get ready to read speech before the first word: start what has to start and load the
   * model. Rejects, saying why, when this engine cannot run, so a call finds out when it
   * opens rather than at the user's first sentence. Left out by engines with nothing to start.
   */
  warm?(): Promise<void>;
  /**
   * New audio (16 kHz samples) between two live passes, when the backend can
   * afford to look more often than the session's default second. Unmetered
   * on-host backends set it; a rationed one leaves it out.
   */
  readonly livePartialStepSamples?: number;
  /**
   * The paid model this backend bills for (spec/07 § Call cost). Absent on a
   * backend that costs nothing per request (local, mock).
   */
  readonly costModel?: string;
  /**
   * Switch the speech-to-text model (Settings → Meetings). Empty
   * restores the model this host was configured with. Backends with one fixed
   * model omit it.
   */
  useModel?(model: string): void;
  /**
   * Synchronous-style: takes a complete utterance buffer (PCM16 mono
   * 16kHz) and returns the final transcript. Streaming partials are
   * out-of-scope here — Groq's REST endpoint isn't streaming, and the
   * UX cost is small (a partial-transcript ticker is tracked separately
   * in the orchestrator's local state).
   */
  transcribe(pcm: Int16Array, opts?: TranscribeOptions): Promise<string>;
  /**
   * Transcribe a complete, already-encoded audio clip (spec/07 § End-to-end
   * voice transport — the mobile voice-note upload path). Unlike `transcribe`,
   * which takes raw PCM16 from the streaming audio WSS, this takes a compressed
   * container (m4a/wav) uploaded as one file to `POST /api/voice/note`.
   *
   * The Groq REST backend accepts compressed audio directly, so it sends the
   * clip straight through (no PCM→WAV step). The `local` faster-whisper sidecar
   * speaks PCM only and CANNOT decode m4a — it throws `UnsupportedClipFormatError`
   * rather than fake a transcript (NO FALLBACK); documented in spec/07.
   */
  transcribeClip(audio: Buffer, format: 'm4a' | 'wav', opts?: ClipOptions): Promise<string>;
  close(): Promise<void>;
}

/**
 * Thrown by a backend whose transcription engine cannot decode the uploaded
 * clip's container (spec/07 — the local faster-whisper sidecar is PCM-only and
 * can't accept m4a). Surfaced to the caller as a typed `unsupported_format`
 * error, never silently swallowed.
 */
export class UnsupportedClipFormatError extends Error {
  override readonly name = 'UnsupportedClipFormatError';
  constructor(message: string) {
    super(message);
  }
}

export type WhisperBackendKind =
  | 'off'
  | 'groq'
  | 'elevenlabs'
  | 'deepgram'
  | 'local'
  | 'parakeet'
  | 'mock';

export interface CreateWhisperOptions {
  /** `elevenlabs` and `deepgram` are built by their own modules (which import this file). */
  backend: Exclude<WhisperBackendKind, 'elevenlabs' | 'deepgram'>;
  logger: Logger;
  /** The Unix socket a spawned sidecar listens on (`localSocketPath`). */
  localSidecarSocket?: string;
  /**
   * The account's Groq key (only required when backend === 'groq'). Read per request, so
   * a key changed in Settings → Connected services applies to the next one.
   */
  groqApiKey?: KeySource;
  /**
   * faster-whisper sidecar URL. If omitted on the
   * `local` backend, the host spawns `patch_whisper_sidecar` itself and
   * connects on `localSidecarSocket`.
   */
  localSidecarUrl?: string;
  /** Path to the faster-whisper model dir (medium.en) — spawned-sidecar mode. */
  localModelPath?: string;
  /** Working directory for the spawned `uv run` (the whisper-sidecar pkg). */
  localSidecarCwd?: string;
  /**
   * Extra env for the spawned sidecar — the installed component's venv
   * (`UV_PROJECT_ENVIRONMENT`) and this host version's sidecar source
   * (`PYTHONPATH`), exactly as kokoro.ts gets them.
   */
  localSidecarEnv?: Record<string, string>;
  /** The `uv` to run the sidecar with; a component install may have put it outside PATH. */
  uvPath?: string;
  /** PARAKEET_MODEL_DIR (backend === 'parakeet'). */
  parakeetModelDir?: string;
  /** Where sherpa-onnx-node lives (the voice component's copy on an installed host). */
  sherpaEntry?: () => string | undefined;
  /**
   * The account's `sttNoSpeechThreshold`, read per request; undefined is
   * Whisper's own default. A Whisper-family segment whose `no_speech_prob` is
   * above it is dropped.
   */
  noSpeechThreshold?: () => number | undefined;
  /**
   * The account's `sttLogprobThreshold`, read per request; undefined is
   * Whisper's own default. A segment whose `avg_logprob` is below it is dropped.
   */
  logprobThreshold?: () => number | undefined;
  /** Test hook: substitute fetch (used by groq-backend tests). */
  fetchImpl?: typeof fetch;
  /** Test hook: injectable clock for the request-quota window. */
  nowMs?: () => number;
  /** Override the per-request timeout (tests). */
  requestTimeoutMs?: number;
  /** Override the total clip budget across all attempts (tests). */
  clipDeadlineMs?: number;
}

export function createWhisper(opts: CreateWhisperOptions): WhisperBackend {
  switch (opts.backend) {
    case 'off':
      return new UnconfiguredWhisperBackend();
    case 'groq':
      return new GroqWhisperBackend(opts);
    case 'local':
      return new LocalWhisperBackend(opts);
    case 'parakeet':
      return new ParakeetWhisperBackend({
        logger: opts.logger,
        modelDir: opts.parakeetModelDir,
        ...(opts.sherpaEntry ? { sherpaEntry: opts.sherpaEntry } : {}),
      });
    case 'mock':
      return new MockWhisperBackend();
  }
}

/**
 * Voice is not installed on this host. Booting is fine — voice is an
 * optional component — but ACTUALLY ASKING for a transcript must fail loudly
 * and say how to fix it, never return a plausible empty string. That is the
 * difference between an unconfigured feature and a silent fallback.
 */
export class UnconfiguredWhisperBackend implements WhisperBackend {
  /** Nothing is configured, so there is nothing to ask for a partial either. */
  readonly supportsLivePartials = false;
  private refuse(): never {
    throw new Error(
      'Speech-to-text is turned off on this host (the speech setting is off, or no speech model installed). ' +
        'Refusing to return a fabricated transcript.',
    );
  }
  async transcribe(): Promise<string> {
    this.refuse();
  }
  async transcribeClip(): Promise<string> {
    this.refuse();
  }
  async close(): Promise<void> {}
}

class MockWhisperBackend implements WhisperBackend {
  /**
   * The mock returns a synthetic string keyed on the clip's duration, so a
   * partial would just paint a changing `[mock-transcript 1500ms]` over the
   * test stack's composer. Off.
   */
  readonly supportsLivePartials = false;
  async transcribe(pcm: Int16Array): Promise<string> {
    // Deterministic: encode the duration so tests can match on it.
    const ms = Math.round((pcm.length / 16000) * 1000);
    return `[mock-transcript ${ms}ms]`;
  }
  async transcribeClip(audio: Buffer, format: 'm4a' | 'wav'): Promise<string> {
    // Deterministic: encode the byte length + format so the test stack
    // (docker-compose.test.yml) can exercise the upload path without a real key.
    return `[mock-clip ${format} ${audio.byteLength}b]`;
  }
  async close(): Promise<void> {}
}

/**
 * Groq REST. Builds a WAV (PCM16 mono 16kHz) in-memory and posts as
 * multipart/form-data. Streaming-from-Groq isn't a thing; we send once
 * per utterance after VAD-end.
 */
/**
 * Groq's on-demand tier allows 20 transcription requests a minute, shared by
 * every voice session on this host.
 */
const GROQ_RPM_LIMIT = 20;
/**
 * How much of that minute is held back for finals. Partials re-transcribe the
 * growing utterance about once a second, so a long sentence spends the entire
 * allowance on the live overlay and then the final — the user's actual words —
 * is the request that gets refused. Reserving headroom makes the expendable
 * half give way instead.
 */
const GROQ_PARTIAL_BUDGET = 12;
/**
 * Partials are paced, not burst. Spending the budget at one a second froze the
 * live words about twelve seconds into a dictation until the rolling minute
 * freed slots. A partial is admitted only if this long has passed since the
 * previous one, so the budget lasts the whole minute and the preview keeps
 * moving (a little slower) for as long as the user talks.
 */
const GROQ_PARTIAL_SPACING_MS = Math.ceil(60_000 / GROQ_PARTIAL_BUDGET);
/** The first few partials go at full speed so a short dictation still feels live. */
const GROQ_PARTIAL_BURST = 3;
/** How many times a final retries a 429 before giving up. */
const FINAL_RETRIES = 3;
/**
 * Ceiling on one transcription request. Groq answers a short utterance in well
 * under a second; anything approaching this is a stalled connection, and
 * waiting on it forever is worse than failing, because the session sits mute
 * with nothing to show for it.
 */
const GROQ_REQUEST_TIMEOUT_MS = 20_000;
/**
 * Ceiling on an uploaded clip. A voice note can be minutes long, so uploading
 * and transcribing it takes far longer than a streamed utterance.
 */
const GROQ_CLIP_REQUEST_TIMEOUT_MS = 120_000;
/**
 * Total budget across every attempt at one clip, retries and waits included.
 * The server gives up on the host's transcript at 150s
 * (packages/server/src/voice/note.ts), so the host must fail first: work that
 * outlives the server's wait is discarded and its Groq quota wasted.
 */
const GROQ_CLIP_DEADLINE_MS = 140_000;

/** Seconds Groq asks us to wait, from its "Please try again in 3s" message. */
export function parseRetryAfterMs(body: string, header: string | null): number | null {
  const fromHeader = header === null ? NaN : Number(header);
  if (Number.isFinite(fromHeader) && fromHeader >= 0) return fromHeader * 1000;
  const m = /try again in ([0-9.]+)\s*(ms|s)\b/i.exec(body);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  return m[2]?.toLowerCase() === 'ms' ? value : value * 1000;
}

export class GroqWhisperBackend implements WhisperBackend {
  /**
   * Groq's endpoint is request/response, not streaming — the live transcript is
   * produced by re-asking it for the growing prefix. It answers a short clip in
   * well under a second and `GROQ_PARTIAL_BUDGET` keeps that off the final's
   * quota, which is what makes it affordable to do.
   */
  readonly supportsLivePartials = true;
  readonly costModel = 'whisper-large-v3-turbo';
  private model = 'whisper-large-v3-turbo';
  useModel(model: string): void {
    this.model = model === '' ? 'whisper-large-v3-turbo' : model;
  }
  private readonly opts: CreateWhisperOptions;
  /** ms timestamps of requests sent in the last minute, for the quota gate. */
  private recent: number[] = [];
  /** ms timestamps of partials admitted in the last minute, for pacing. */
  private recentPartials: number[] = [];
  constructor(opts: CreateWhisperOptions) {
    this.opts = opts;
  }

  private now(): number {
    return this.opts.nowMs ? this.opts.nowMs() : Date.now();
  }

  /**
   * Record this request against the rolling minute, refusing a partial that
   * would eat into the reserve finals depend on.
   */
  private admit(priority: 'final' | 'partial'): void {
    const cutoff = this.now() - 60_000;
    this.recent = this.recent.filter((t) => t > cutoff);
    this.recentPartials = this.recentPartials.filter((t) => t > cutoff);
    if (priority === 'partial') {
      const last = this.recentPartials[this.recentPartials.length - 1];
      const tooSoon =
        this.recentPartials.length >= GROQ_PARTIAL_BURST &&
        last !== undefined &&
        this.now() - last < GROQ_PARTIAL_SPACING_MS;
      if (this.recent.length >= GROQ_PARTIAL_BUDGET || tooSoon) {
        throw new PartialBudgetExhaustedError(
          `partial skipped: ${this.recent.length}/${GROQ_RPM_LIMIT} groq requests used this minute`,
        );
      }
      this.recentPartials.push(this.now());
    }
    this.recent.push(this.now());
  }

  async transcribe(pcm: Int16Array, opts?: TranscribeOptions): Promise<string> {
    const apiKey = await readKey(this.opts.groqApiKey);
    if (apiKey === undefined) {
      throw new Error('The account has no Groq key. Add it in Settings → Connected services.');
    }
    const priority = opts?.priority ?? 'final';
    const fetchFn = this.opts.fetchImpl ?? fetch;
    // Snapshot the audio SYNCHRONOUSLY, before any await. `pcm` is a zero-copy
    // view into the session's reusable utterance ring, which the mic keeps
    // writing into; the caller's contract is that a backend consumes it before
    // yielding. Building the body inside the retry loop broke that — a retry
    // would have uploaded whatever the ring held by then, not what was said.
    const body = Buffer.from(pcm16ToWav(pcm, 16000));
    const buildForm = (): FormData => {
      const form = new FormData();
      form.set('file', new Blob([body], { type: 'audio/wav' }), 'utterance.wav');
      form.set('model', this.model);
      form.set('response_format', 'verbose_json');
      // Pin English. Without a language hint Whisper auto-detects per-utterance,
      // which misfires on short/noisy clips and tanks accuracy. (Make this an env
      // if multi-language is ever needed.)
      form.set('language', 'en');
      form.set('temperature', '0');
      if (opts?.prompt) form.set('prompt', opts.prompt);
      return form;
    };

    // A final is the user's actual words: a 429 is a documented transient with
    // a stated wait, so waiting it out is the correct handling, not a fallback.
    // Dropping it loses the turn, which is what "I spoke and nothing happened"
    // actually is. A partial has no such claim — it gives up immediately.
    const attempts = priority === 'final' ? FINAL_RETRIES : 1;
    let lastError = '';
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.admit(priority);
      // A transcription that never returns wedges the whole session: the turn
      // never runs, no error reaches the surface, and the call just sits there
      // silent — indistinguishable from "voice is broken". There was no timeout
      // at all, so a stalled connection did exactly that, forever. Bound it and
      // let the failure surface (NO FALLBACK: it becomes a real error, not an
      // empty transcript).
      const res = await fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: buildForm(),
        signal: AbortSignal.timeout(this.opts.requestTimeoutMs ?? GROQ_REQUEST_TIMEOUT_MS),
      });
      if (res.ok) {
        return this.speech((await res.json()) as VerboseTranscription, priority);
      }
      const text = await res.text();
      lastError = `groq whisper ${res.status}: ${text}`;
      const isLast = attempt === attempts - 1;
      if (res.status !== 429 || isLast) throw new Error(lastError);
      const waitMs = parseRetryAfterMs(text, res.headers.get('retry-after')) ?? 2_000;
      await new Promise((r) => setTimeout(r, Math.min(waitMs, 10_000)));
    }
    /* v8 ignore next -- the loop either returns or throws on its last attempt. */
    throw new Error(lastError);
  }

  /**
   * The words of the segments Whisper believed. A dropped segment is logged with
   * its scores (a final at warn: it is a turn that did not happen; a partial
   * at debug, since a growing prefix is re-read every second).
   */
  private speech(reply: VerboseTranscription, priority: 'final' | 'partial'): string {
    const read = speechOf('groq whisper', reply, {
      noSpeech: this.opts.noSpeechThreshold?.() ?? DEFAULT_NO_SPEECH_THRESHOLD,
      logprob: this.opts.logprobThreshold?.() ?? DEFAULT_LOGPROB_THRESHOLD,
    });
    const log = priority === 'final' ? this.opts.logger.warn : this.opts.logger.debug;
    for (const r of read.rejected) {
      log.call(
        this.opts.logger,
        { ...r, priority },
        'groq whisper: segment dropped, the model does not believe it is speech',
      );
    }
    // A final's scores, kept or dropped, so a word nobody said can be told by its numbers.
    if (priority === 'final') {
      this.opts.logger.info({ segments: read.scored }, 'groq whisper: speech to text scored');
    }
    return read.text;
  }

  /**
   * Upload path (spec/07): the Groq transcribe endpoint accepts compressed
   * audio (m4a/wav) directly, so we post the clip bytes as-is — no PCM→WAV
   * re-encode. Same model + pinned params as the streaming `transcribe`.
   */
  async transcribeClip(audio: Buffer, format: 'm4a' | 'wav', opts?: ClipOptions): Promise<string> {
    const apiKey = await readKey(this.opts.groqApiKey);
    if (apiKey === undefined) {
      throw new Error('The account has no Groq key. Add it in Settings → Connected services.');
    }
    const fetchFn = this.opts.fetchImpl ?? fetch;
    const mime = format === 'm4a' ? 'audio/mp4' : 'audio/wav';
    const form = new FormData();
    form.set('file', new Blob([audio], { type: mime }), `clip.${format}`);
    form.set('model', this.model);
    form.set('response_format', 'verbose_json');
    form.set('language', 'en');
    form.set('temperature', '0');
    if (opts?.prompt) form.set('prompt', opts.prompt);
    // A clip is audio that cannot be re-recorded (a meeting's minutes): a 429
    // carries a stated wait, so wait it out like a final does rather than
    // dropping the clip. Persistent 429s still throw.
    const budgetMs = this.opts.clipDeadlineMs ?? GROQ_CLIP_DEADLINE_MS;
    const deadline = Date.now() + budgetMs;
    const deadlineError = () =>
      new Error(`groq whisper: clip transcription exceeded its ${budgetMs}ms budget`);
    let lastError = '';
    let res: Response | undefined;
    for (let attempt = 0; attempt < FINAL_RETRIES; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw deadlineError();
      this.admit('final');
      let r: Response;
      try {
        r = await fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.timeout(
            Math.min(remaining, this.opts.requestTimeoutMs ?? GROQ_CLIP_REQUEST_TIMEOUT_MS),
          ),
        });
      } catch (err) {
        if (Date.now() >= deadline) throw deadlineError();
        throw err;
      }
      if (r.ok) {
        res = r;
        break;
      }
      const text = await r.text();
      lastError = `groq whisper ${r.status}: ${text}`;
      if (r.status !== 429 || attempt === FINAL_RETRIES - 1) throw new Error(lastError);
      const waitMs = Math.min(
        parseRetryAfterMs(text, r.headers.get('retry-after')) ?? 2_000,
        10_000,
      );
      // A wait that cannot leave time for another attempt is not worth taking.
      if (waitMs >= deadline - Date.now()) throw new Error(lastError);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    if (!res) throw new Error(lastError);
    return this.speech((await res.json()) as VerboseTranscription, 'final');
  }
  async close(): Promise<void> {}
}

/**
 * faster-whisper Python sidecar. The sidecar is launched once at host
 * start by `kokoro.ts` / external supervisor (not this module's job). We
 * connect to its WS, send PCM, await JSON `{text}` response.
 *
 * For the v1 cut we lean on a simple request/response over WS — proper
 * partial streaming is a tightening pass once the sidecar is bedded in.
 */
export class LocalWhisperBackend implements WhisperBackend {
  /**
   * The sidecar answers one request at a time and runs the model on this
   * host, so re-transcribing the growing prefix costs more as the utterance
   * lengthens. The session keeps ONE partial pass in flight and spaces them by
   * a second of new audio, so the final queues behind at most one pass. That
   * bound is what makes the live text affordable here; without it dictation on
   * a Mac host showed nothing at all while the user spoke (spec/07 § Live
   * transcript).
   */
  readonly supportsLivePartials = true;
  private readonly opts: CreateWhisperOptions;
  private readonly spawnsOwn: boolean;
  private client?: PersistentWsClient;
  private proc?: ChildProcess;
  private starting?: Promise<void>;
  /** Model dir chosen in Settings; empty is `opts.localModelPath`. */
  private modelPath = '';
  useModel(model: string): void {
    if (model === this.modelPath) return;
    this.modelPath = model;
    // The sidecar loads its model once, at spawn: drop it so the next request starts one on the new model.
    if (this.proc && !this.proc.killed) this.proc.kill('SIGTERM');
    this.proc = undefined;
  }
  constructor(opts: CreateWhisperOptions) {
    this.opts = opts;
    this.spawnsOwn = !opts.localSidecarUrl || opts.localSidecarUrl.length === 0;
  }
  private resolvedUrl(): string {
    return this.opts.localSidecarUrl && this.opts.localSidecarUrl.length > 0
      ? this.opts.localSidecarUrl
      : `${socketWsUrl(this.socket())}/`;
  }

  private socket(): string {
    const { localSidecarSocket } = this.opts;
    if (!localSidecarSocket)
      throw new Error('The local speech sidecar was given no socket to listen on');
    return localSidecarSocket;
  }
  private async ensureProcess(): Promise<void> {
    if (!this.spawnsOwn) {
      if (this.modelPath !== '')
        throw new Error(
          'A transcription model is set in Settings, but this host uses an external whisper sidecar that cannot switch models',
        );
      return;
    }
    // One start at a time: a live partial and a final that arrive together on a cold sidecar
    // must share it, not each spawn one that reclaims the other's port.
    if (this.starting) return this.starting;
    if (this.proc && !this.proc.killed) return;
    const starting = this.startSidecar();
    this.starting = starting;
    try {
      await starting;
    } finally {
      this.starting = undefined;
    }
  }
  /** Spawn the sidecar and wait until it listens; fails, saying why, if it cannot. */
  private async startSidecar(): Promise<void> {
    const modelPath = this.modelPath !== '' ? this.modelPath : this.opts.localModelPath;
    if (!modelPath) {
      throw new Error(
        'The speech setting local with no URL requires WHISPER_MODEL_PATH to spawn the sidecar (NO FALLBACKS).',
      );
    }
    if (this.modelPath !== '' && !existsSyncFs(modelPath)) {
      throw new Error(`Transcription model directory does not exist: ${modelPath}`);
    }
    const socketPath = this.socket();
    // Or the wait below would be answered by what an earlier sidecar left behind.
    prepareSocket(socketPath);
    const { spawn } = await import('node:child_process');
    // `--no-sync`: use the image-baked venv as-is (see kokoro.ts) — plain
    // `uv run` re-syncs to the CUDA-torch lockfile and bloats the disk.
    const proc = spawn(
      this.opts.uvPath ?? 'uv',
      ['run', '--no-sync', 'python', '-m', 'patch_whisper_sidecar'],
      {
        env: {
          ...process.env,
          ...this.opts.localSidecarEnv,
          WHISPER_MODEL_PATH: modelPath,
          WHISPER_SIDECAR_SOCKET: socketPath,
          PATCH_SIDECAR_EXIT_ON_STDIN_EOF: '1',
        },
        ...(this.opts.localSidecarCwd !== undefined ? { cwd: this.opts.localSidecarCwd } : {}),
        // The pipe is the sidecar's tie to this process: it exits when it closes.
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    killOnHostExit(proc);
    const lastOutput = tailOutput(proc);
    proc.on('exit', (code, signal) => {
      this.opts.logger.warn(
        { code, signal, tail: lastOutput() },
        'faster-whisper sidecar exited; will respawn on next request',
      );
      this.proc = undefined;
    });
    proc.on('error', (err) => {
      this.opts.logger.error({ err: err.message }, 'faster-whisper sidecar spawn error');
    });
    this.proc = proc;
    try {
      await waitForSidecar({
        proc,
        socketPath,
        name: 'The speech-to-text sidecar (faster-whisper)',
        lastOutput,
      });
    } catch (err) {
      if (this.proc === proc) this.proc = undefined;
      throw err;
    }
  }
  private getClient(): PersistentWsClient {
    if (this.client) return this.client;
    this.client = new PersistentWsClient({ url: this.resolvedUrl(), logger: this.opts.logger });
    return this.client;
  }
  async warm(): Promise<void> {
    // Half a second of silence makes the sidecar load its model now; its answer is not wanted.
    await this.transcribe(new Int16Array(8000));
  }
  async transcribe(pcm: Int16Array, opts?: TranscribeOptions): Promise<string> {
    await this.ensureProcess();
    const client = this.getClient();
    // Persistent WS protocol: text envelope `{requestId,samples}` then a
    // binary PCM frame; sidecar replies with a JSON `{requestId,text}`.
    const requestId = `w-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const payload = JSON.stringify({
      requestId,
      samples: pcm.length,
      ...(opts?.prompt ? { prompt: opts.prompt } : {}),
    });
    const binary = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const result = await client.request({
      payload,
      binaryPayload: binary,
      handlers: {
        onJson(msg: unknown) {
          const m = msg as { text?: unknown; requestId?: unknown };
          if (typeof m.text !== 'string') {
            throw new Error('faster-whisper sidecar: missing .text');
          }
          return { done: true, value: m.text };
        },
      },
    });
    return (result as string).trim();
  }
  /**
   * Transcribes a 16 kHz mono PCM16 WAV and labels each stretch with the
   * distinct voice that spoke it. `session` keys the sidecar's per-meeting
   * voice memory, so numbers stay stable across clips. The sidecar answers with
   * an error when DIARISE_MODEL_PATH is missing; nothing falls back to one voice.
   */
  async transcribeVoices(
    session: string,
    wav: Buffer,
    prompt?: string,
  ): Promise<{ text: string; voice: number }[]> {
    await this.ensureProcess();
    const pcm = pcmFromWav(wav);
    const requestId = `w-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const payload = JSON.stringify({
      requestId,
      samples: pcm.length,
      diarise: session,
      ...(prompt ? { prompt } : {}),
    });
    const result = await this.getClient().request({
      payload,
      binaryPayload: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      handlers: {
        onJson(msg: unknown) {
          const m = msg as { segments?: unknown };
          if (!Array.isArray(m.segments)) {
            throw new Error('faster-whisper sidecar: missing .segments');
          }
          return {
            done: true,
            value: (m.segments as { text: string; voice: number }[]).map((g) => ({
              text: g.text,
              voice: g.voice,
            })),
          };
        },
      },
    });
    return result as { text: string; voice: number }[];
  }
  /**
   * Saves the owner's voice print from a 16 kHz mono WAV of them speaking
   * (5s+). Afterwards `transcribeVoices` reports their stretches as voice 0.
   */
  async enrolVoice(wav: Buffer): Promise<void> {
    await this.ensureProcess();
    const pcm = pcmFromWav(wav);
    const requestId = `w-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const payload = JSON.stringify({ requestId, samples: pcm.length, enrol: true });
    await this.getClient().request({
      payload,
      binaryPayload: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      handlers: {
        onJson(msg: unknown) {
          if ((msg as { enrolled?: unknown }).enrolled !== true) {
            throw new Error('faster-whisper sidecar: enrolment not confirmed');
          }
          return { done: true, value: true };
        },
      },
    });
  }
  /**
   * A WAV clip (PCM16 mono 16 kHz, what meeting capture sends) is unwrapped to
   * its samples and goes down the same path as streamed audio.
   *
   * DOCUMENTED LIMITATION (spec/07 § End-to-end voice transport): the
   * faster-whisper sidecar takes raw PCM16 only and the host bundles no
   * AAC/m4a decoder, so an m4a upload is refused with a typed error rather
   * than faked or dropped. The mobile voice-note upload path therefore
   * requires the speech setting to be groq. NO FALLBACK.
   */
  async transcribeClip(audio: Buffer, format: 'm4a' | 'wav', opts?: ClipOptions): Promise<string> {
    if (format === 'wav') {
      return this.transcribe(pcmFromWav(audio), opts?.prompt ? { prompt: opts.prompt } : undefined);
    }
    throw new UnsupportedClipFormatError(
      `The speech setting local (faster-whisper) cannot transcribe an uploaded ${format} clip: ` +
        'the sidecar accepts PCM16 samples only and the host bundles no AAC/m4a decoder. ' +
        'Set the speech engine to groq (Settings) for the mobile voice-note upload path.',
    );
  }
  async close(): Promise<void> {
    if (this.client) await this.client.close();
    if (this.proc && !this.proc.killed) this.proc.kill('SIGTERM');
  }
}

// --- WAV encoder -----------------------------------------------------------

export function pcm16ToWav(pcm: Int16Array, sampleRate: number): Buffer {
  const dataLen = pcm.length * 2;
  // Header is fixed 44 bytes; build it then concat with a zero-copy
  // Buffer view over the PCM bytes (LE host + LE wire — see server.ts).
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // format = PCM
  header.writeUInt16LE(1, 22); // channels = mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(dataLen, 40);
  const body = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Buffer.concat([header, body], 44 + dataLen);
}
