// Voice session orchestrator (group 13).
//
// One instance per active audio WSS connection. Owns the per-session VAD,
// current chatId (focus-follow), and the state machine:
//
//   connecting → listening → transcribing → thinking → speaking → listening
//
// Barge-in: VAD start fires while state === 'speaking' → cancel the
// in-flight Kokoro stream, drop buffered TTS PCM, transition straight to
// 'listening' (or 'transcribing' if VAD-end then arrives quickly).

import { SpeakerGate, SPEAKER_SETUP_HINT } from './deviceVoice.js';
import { audioErrorFor } from './providerLimits.js';
import type { Logger } from 'pino';
import type { ChatInputSource, WireEvent } from '@patch/wire';
import type { AudioSurfaceKind, AudioSessionMode } from '@patch/wire/audio';
import type { AudioEvent } from '@patch/wire/audio';
import type { Vad } from './vad.js';
import type { LiveTranscriptStream, WhisperBackend } from './whisper.js';
import type { TtsSpeaker, TtsSynthesis } from './tts.js';
import { DEFAULT_ADDRESS_WORD, isAddressed, modeRequiresAddress } from '@patch/wire/audio';
import { stripMarkdownForSpeech, extractSentences } from './speechText.js';
import type { VoiceSessionLike } from './voice-session-like.js';
import { FollowUpWindow } from './follow-up.js';
import { NotePreview } from './note-preview.js';
import { approvalQuestion, SpokenApproval, type WaitingApproval } from './spokenApproval.js';
import { GROQ_MIN_BILLED_SECONDS, type EngineCosting, type SttUsage } from './voiceCost.js';
import type { AudioSessionRole } from '@patch/wire/audio';

export type SessionState = 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

/** The two ingress sources a voice session can produce. */
export type VoiceTurnSource = Extract<ChatInputSource, { kind: 'voice-app' | 'voice-device' }>;

export interface SessionInit {
  sessionId: string;
  accountId: string;
  surfaceId: string;
  /** Audio-plane surface kind — includes `'device'` for physical speakers. */
  surfaceKind: AudioSurfaceKind;
  chatId: string;
  role: AudioSessionRole;
  /**
   * Physical voice-device identity. Present iff `surfaceKind === 'device'`.
   * Drives the `[voice • device:<deviceId>]` turn tag + TTS auto-route back to
   * the originating device (spec/06, spec/16).
   */
  deviceId?: string;
  /**
   * Mode this session opens in (spec/07 § Session modes). Undefined is `call`,
   * which is what a note and a device session always are.
   */
  mode?: AudioSessionMode;
  /**
   * Address word this session listens for in `waiting` / `working` (spec/07
   * § Session modes). Undefined uses {@link DEFAULT_ADDRESS_WORD}.
   */
  addressWord?: string;
  /** Seconds after Patch speaks in which an utterance counts as addressed; undefined is 0, off. */
  followUpSeconds?: number;
  /** A dictation whose surface carries on from `audio.dictation_confirmed` after a drop. */
  resumable?: boolean;
  /** Smart Turn's finished threshold, and Silero's, for a hands-free session's gate (spec/07 § Session modes). */
  turnComplete?: number;
  vadThreshold?: number;
  minSpeechMs?: number;
  /**
   * Why an agent rang, on the call that answers its `patch_call` (spec/07 §
   * Agent-initiated voice). The voice opens the call by saying it.
   */
  callReason?: string;
}

export interface SessionDeps {
  vad: Vad;
  whisper: WhisperBackend;
  tts: TtsSpeaker;
  logger: Logger;
  /**
   * Forward an audio control event back to the surface WS. Binary PCM
   * frames go through `sendBinary` separately.
   */
  sendAudio: (ev: AudioEvent) => void;
  sendBinary: (pcm: Int16Array) => void;
  /**
   * Submit a finalised user turn to the host's chat pipeline. The wire
   * `ChatInputSource` is stamped automatically; only the message text is
   * provided here. Returns the assistant's full reply text once the SDK
   * turn finishes — the orchestrator then feeds it into Kokoro.
   */
  /** Who is speaking, on a shared device (deviceVoice.ts). Absent: judged from the surface kind. */
  gate?: SpeakerGate;
  submitUserTurn: (args: {
    chatId: string;
    message: string;
    source: VoiceTurnSource;
    /**
     * Streaming hook: called with each incremental chunk of the assistant's
     * reply text as it generates, so the session can synthesise + speak
     * complete sentences while later tokens are still arriving (spec/07 —
     * "Kokoro starts speaking on the first sentence boundary"). Optional: a
     * backend that doesn't stream simply never calls it, and the session
     * speaks the full returned reply at the end (fallback).
     */
    onReplyText?: (chunk: string) => void;
  }) => Promise<string>;
  /**
   * Returns the currently configured voice for this host's speech engine (a
   * Kokoro voice name, or an ElevenLabs voice id when that engine is chosen), or
   * undefined to use the sidecar's own default. Read on every synthesis call
   * so a settings change takes effect on the next utterance without a session
   * restart.
   */
  getTtsVoice?: () => string | undefined;
  /**
   * Optional hook for fanout WireEvents (e.g. emitting the user's
   * transcribed message into chat history via the existing emit pipeline).
   * Group 13 keeps this thin: orchestrator calls submitUserTurn, which
   * goes through the host's existing chat path; fanout happens there.
   */
  emitWire?: (ev: WireEvent) => void;
  /**
   * Spec/07 § Permission prompts during voice: the approvals the chat waits on,
   * which the session says aloud, and the way a spoken yes or no answers one.
   * Both optional — the in-process audio smoke tests don't wire the host.
   */
  waitingApprovals?: (chatId: string) => WaitingApproval[];
  answerApproval?: (requestId: string, approve: boolean) => void;
}

// Ring-buffer capacity for the live utterance: 30s @ 16 kHz mono int16 =
// 960KB. Allocated ONCE per session (group 14, M3) so end-of-utterance no
// longer pays a fresh `Int16Array(total)` + `mergeFrames` copy inside the
// <800ms STT budget window.
const UTTERANCE_CAP_SAMPLES = 30 * 16000;

// --- live (interim) transcript, spec/03 `audio.transcript_partial` ----------
// Emitted only by a backend that declares partials worth attempting
// (`WhisperBackend.supportsLivePartials`). No STT here streams; the live text
// is the growing utterance prefix re-transcribed about once a second. Two
// things make that honest rather than a fake: the backend keeps a slice of its
// per-minute quota back so the FINAL — the user's actual words — can never be
// refused by a partial.
/** Don't transcribe a prefix shorter than this (0.5 s @ 16 kHz). */
const PARTIAL_MIN_TOTAL_SAMPLES = 8000;
/** Minimum NEW audio between two interim transcriptions (1.0 s @ 16 kHz). */
const PARTIAL_MIN_STEP_SAMPLES = 16000;

export class VoiceSession implements VoiceSessionLike {
  private state: SessionState = 'connecting';
  private readonly init: SessionInit;
  private readonly deps: SessionDeps;
  private currentChatId: string;
  /** Pre-allocated linear buffer for the live utterance. */
  private readonly utterance: Int16Array = new Int16Array(UTTERANCE_CAP_SAMPLES);
  private utteranceLen = 0;
  private ttsStream?: TtsSynthesis;
  private bargedIn = false;
  /** The call has ended: nothing more is synthesised, whatever the chat turn goes on writing. */
  private closed = false;
  private speakPromise?: Promise<void>;
  // --- streaming-TTS turn state (spec/07 § Voice reply) ---
  // While true, speak() is one sentence of a larger streamed reply: it does NOT
  // reset `bargedIn` (the turn owns that) and does NOT emit the closing
  // `audio.tts_end` / flip to 'listening' (the turn's endStream does, once).
  private streamingTurn = false;
  /**
   * Current session mode (spec/07 § Session modes). Mutable: the surface flips
   * it mid-session with `audio.mode` and nothing is torn down.
   */
  private mode: AudioSessionMode;
  /** The follow-up window: when Patch last finished speaking, and the surface's countdown. */
  private readonly followUp: FollowUpWindow;
  // --- what actually happened on this session, for the closing summary ---
  private micFrames = 0;
  private micSamples = 0;
  private vadEvents = 0;
  private turns = 0;
  /** Accumulates streamed reply text until a full sentence can be split off. */
  private speechBuffer = '';
  /** FIFO of complete, markdown-stripped sentences awaiting synthesis. */
  private speakQueue: string[] = [];
  /** The in-flight queue-drain, so endStream can await it. */
  private drainPromise?: Promise<void>;
  /** Whether ANY sentence was streamed this turn (else speak the full reply). */
  private spokeThisTurn = false;
  /**
   * Whether any TTS audio actually reached the surface this turn. A turn that
   * ends with this still false has failed its down leg — `endStream` says so
   * with an `audio.error` rather than closing on a bare `audio.tts_end`
   * (the exact silent-failure mode A1-17 caught).
   */
  private spokeAudioThisTurn = false;
  /**
   * Set when speech was deliberately SUPPRESSED (the mock backend's auto-reply,
   * which must never be spoken — it feeds back into the device's own mic). A
   * suppressed turn is silent on purpose, so it is not reported as a failure.
   */
  private suppressedThisTurn = false;
  /** Timestamps for the latency-budget telemetry. */
  private utteranceEndTs?: number;
  /**
   * spec/07 ## Voice-input modes — mode 1 (voice note): a note is a SINGLE
   * utterance bounded by the GESTURE, not by VAD silence. "Either gesture, esc
   * cancels without sending. After send, the audio is committed as a user
   * turn." So in `voice-note` mode the STT transcript is buffered here as it
   * arrives (driving the live overlay) but is NOT turned into a chat turn until
   * the gesture-end commit (`finalizeNote`, fired by `session_end {committed}`).
   * Esc → `session_end {cancelled}` → ws.close() with NO finalize → this is
   * dropped and zero turns are submitted. Undefined until any STT lands.
   */
  private pendingNoteTranscript?: string;
  // --- live interim-transcript state (see PARTIAL_* above) ---
  /** An interim transcription is awaiting its result. */
  private partialInFlight = false;
  /** `utteranceLen` when the last interim transcription was kicked off. */
  private partialAtSamples = 0;
  /** Last partial text emitted, so an unchanged prefix isn't re-sent. */
  private lastPartialText = '';
  /** Set when interim STT failed; stops retrying for the current utterance. */
  private partialsDisabledForUtterance = false;
  /** Streaming live words for the utterance in progress (backends with `openLiveStream`). */
  private liveStream?: LiveTranscriptStream;
  // A NOTE is dictation: its live transcript covers everything said since the
  // gesture began, not just the phrase since the last pause. Only a backend
  // that streams its words gives one; a clip reader's words arrive once the
  // note ends (note-preview.ts).
  /** Voice note only (not a device): the live words while the user talks. */
  private notePreview?: NotePreview;
  /** Bumped at each phrase boundary; a partial from an earlier phrase is stale. */
  private phraseSeq = 0;

  /** True for mode-1 voice notes (gesture-bounded single turn). */
  private get isNote(): boolean {
    return this.init.role === 'voice-note';
  }

  private readonly gate: SpeakerGate;
  /** The permission this session has asked the user about, if any. */
  private readonly approval: SpokenApproval;
  /** A question about a permission is on its way to being said. */
  private askingApproval = false;
  /** Something came to wait meanwhile: look again once that question is done with. */
  private askAgain = false;
  /** That question, while it is being said. */
  private question: Promise<void> | undefined;
  /** When the surface will have played everything sent to it, as its length says. */
  private playsUntil = 0;

  constructor(init: SessionInit, deps: SessionDeps) {
    this.init = init;
    this.gate = deps.gate ?? SpeakerGate.unwired(init.surfaceKind, init.surfaceId);
    this.followUp = new FollowUpWindow({
      ms: (init.followUpSeconds ?? 0) * 1000,
      send: (seconds) =>
        deps.sendAudio({ type: 'audio.follow_up', sessionId: init.sessionId, seconds }),
    });
    // spec/07 § Call cost — every STT request this session makes, partials
    // included, is counted on its way through.
    const whisper = deps.whisper;
    const stt = this.stt;
    const counted: WhisperBackend = Object.create(whisper) as WhisperBackend;
    counted.transcribe = async (pcm, opts) => {
      const text = await whisper.transcribe(pcm, opts);
      const seconds = pcm.length / 16000;
      stt.requests += 1;
      stt.audioSeconds += seconds;
      // Only Groq bills a request for at least 10 s; every other engine bills the audio.
      stt.billedSeconds += whisper.costModel?.startsWith('whisper-large')
        ? Math.max(GROQ_MIN_BILLED_SECONDS, seconds)
        : seconds;
      return text;
    };
    if (whisper.openLiveStream) {
      // A live stream is billed by the audio it was sent; count it when it closes.
      counted.openLiveStream = (onText, onError) => {
        const inner = whisper.openLiveStream!(onText, onError);
        let counted = false;
        return {
          push: (pcm) => inner.push(pcm),
          get audioSeconds() {
            return inner.audioSeconds;
          },
          close: () => {
            if (!counted) {
              counted = true;
              stt.requests += 1;
              stt.audioSeconds += inner.audioSeconds;
              stt.billedSeconds += inner.audioSeconds;
            }
            inner.close();
          },
        };
      };
    }
    this.whisper = counted;
    this.deps = deps;
    this.currentChatId = init.chatId;
    this.approval = new SpokenApproval({
      waiting: () => deps.waitingApprovals?.(this.currentChatId) ?? [],
      respond: (requestId, approve) => {
        deps.logger.info(
          { sessionId: init.sessionId, chatId: this.currentChatId, requestId, approve },
          'voice-session: spoken permission answer',
        );
        deps.answerApproval?.(requestId, approve);
      },
      addressWord: init.addressWord,
    });
    this.mode = init.mode ?? 'call';
    // NOT for a `surfaceKind: 'device'` session — the firmware's wire is kept
    // byte-identical, and a speaker has no overlay to paint.
    if (init.role === 'voice-note' && init.surfaceKind !== 'device') {
      this.notePreview = new NotePreview({
        send: (text) =>
          deps.sendAudio({ type: 'audio.transcript_partial', sessionId: init.sessionId, text }),
      });
    }
  }

  private readonly stt: SttUsage = { requests: 0, audioSeconds: 0, billedSeconds: 0 };
  /** `deps.whisper`, counting what it is asked to transcribe. */
  private readonly whisper: WhisperBackend;

  engineCosting(): EngineCosting {
    const model = this.whisper.costModel;
    if (model === undefined) {
      return { backend: 'local', model: 'local', tokens: null, stt: null };
    }
    return { backend: 'local', model, tokens: null, stt: { ...this.stt } };
  }

  /** No voice agent on `local`: every utterance already is the agent's turn, and its reply is spoken. */
  unspoken(): string {
    return '';
  }

  pushMessage(): boolean {
    return false;
  }

  /** A session with no voice agent holds nothing for the line (only app calls are held). */
  setLine(): void {}

  /**
   * What the session actually did, logged when it closes. A call the user says
   * "didn't work" about is otherwise a pair of log lines with nothing between
   * them, and every cause looks identical: no mic audio, no end-of-utterance,
   * no transcript, no reply. These four numbers separate them at a glance.
   */
  stats(): {
    micFrames: number;
    micSeconds: number;
    vadEvents: number;
    turns: number;
  } {
    return {
      micFrames: this.micFrames,
      micSeconds: Number((this.micSamples / 16000).toFixed(1)),
      vadEvents: this.vadEvents,
      turns: this.turns,
    };
  }

  getMode(): AudioSessionMode {
    return this.mode;
  }

  /** spec/07 § Session modes — flip the open session's mode. */
  setMode(next: AudioSessionMode): void {
    if (this.mode === next) return;
    this.mode = next;
    this.deps.logger.info(
      { sessionId: this.init.sessionId, mode: next },
      'voice-session: mode changed',
    );
  }

  getState(): SessionState {
    return this.state;
  }

  getCurrentChatId(): string {
    return this.currentChatId;
  }

  /**
   * Assign the session state AND announce the transition to the surface as an
   * `audio.state` frame so the overlay can render LISTENING → TRANSCRIBING →
   * THINKING → SPEAKING live (spec/15 § Voice states). No-op if unchanged.
   *
   * NOT emitted to `surfaceKind: 'device'` sessions — the firmware ignores
   * unknown control frames and we keep its wire byte-identical. The
   * post-speaking return-to-listening is deliberately a bare assignment (see
   * `speak`'s finally) so `audio.tts_end` stays the last frame of a turn; the
   * surface maps tts_end → listening itself.
   */
  private setState(next: SessionState): void {
    if (this.state === next) return;
    this.state = next;
    this.followUp.setSpeaking(next === 'speaking');
    this.deps.sendAudio({ type: 'audio.state', sessionId: this.init.sessionId, state: next });
  }

  /**
   * Return to listening after speaking. A bare assignment rather than
   * `setState`, because `audio.tts_end` is the surface's signal that speaking
   * finished and must stay the LAST frame of the turn; it also stamps the
   * moment speech ended, which is what opens the follow-up window (spec/07
   * § Session modes).
   */
  private settleToListening(): void {
    this.state = 'listening';
    this.followUp.setSpeaking(false);
  }

  /** Surface emitted `chat.focus_change` — re-target the next utterance. */
  setFocus(chatId: string): void {
    this.currentChatId = chatId;
    this.deps.logger.debug(
      { sessionId: this.init.sessionId, chatId },
      'voice-session: focus follow',
    );
  }

  /** First wire event after WS upgrade. Promotes to 'listening'. */
  onSessionStart(): void {
    if (this.state !== 'connecting') {
      this.deps.logger.warn(
        { sessionId: this.init.sessionId, state: this.state },
        'voice-session: duplicate session_start',
      );
      return;
    }
    this.setState('listening');
  }

  /**
   * Feed one mic PCM frame (16 kHz mono, 30 ms = 480 samples is the canonical
   * frame size). Returns nothing — side effects are state transitions and
   * outbound `audio.*` events.
   */
  async onMicFrame(pcm: Int16Array): Promise<void> {
    if (this.state === 'connecting') return;
    // Enough to tell, from the log alone, whether a silent call is a surface
    // that never sent audio or a VAD that never heard the end of it. Without
    // this a dead call logs "session started" then "session ended" and nothing
    // in between, which is indistinguishable from every other cause.
    this.micFrames += 1;
    this.micSamples += pcm.length;
    if (this.micFrames === 1) {
      this.deps.logger.info(
        { sessionId: this.init.sessionId, samples: pcm.length },
        'voice-session: first mic frame in',
      );
    }
    // VAD on the mic as it arrives. Every surface cancels its own speaker's
    // echo before the audio leaves it (spec/07 § Barge-in), so there is
    // nothing to subtract here.
    const result = await this.deps.vad.feed(pcm, (pcm.length / 16000) * 1000);
    if (result.event === 'utterance_start' || result.event === 'utterance_end') {
      this.vadEvents += 1;
      this.deps.logger.info(
        { sessionId: this.init.sessionId, event: result.event, state: this.state },
        'voice-session: vad',
      );
    }
    if (result.event === 'utterance_start') {
      // Before anything is awaited: an end that lands while a barge-in is still cutting the
      // reply must find that Silero heard this speech.
      this.heardSpeech = true;
      if (this.state === 'speaking') {
        // Barge-in: kill TTS, drop buffered audio, go to listening.
        this.bargedIn = true;
        this.stopPlayback();
        if (this.ttsStream) {
          await this.ttsStream.cancel();
          this.ttsStream = undefined;
        }
        this.deps.sendAudio({
          type: 'audio.barge_in',
          sessionId: this.init.sessionId,
          at: Date.now(),
        });
        this.deps.sendAudio({
          type: 'audio.tts_end',
          sessionId: this.init.sessionId,
          bargedIn: true,
        });
        this.setState('listening');
      }
      this.notePreview?.speechStart();
      this.phraseSeq += 1;
      this.utteranceLen = 0;
      this.resetPartials();
      this.openLiveStream();
    }
    if (this.state === 'listening' || this.state === 'speaking') {
      if (this.state === 'listening') this.liveStream?.push(pcm.slice());
      // Append `pcm` into the pre-allocated utterance buffer. If the
      // utterance overflows 30s, drop the head — STT can't usefully work
      // on a half-hour utterance anyway.
      const room = this.utterance.length - this.utteranceLen;
      if (pcm.length <= room) {
        this.utterance.set(pcm, this.utteranceLen);
        this.utteranceLen += pcm.length;
      } else {
        // Slide window: keep the tail.
        const keep = this.utterance.length - pcm.length;
        if (keep > 0) {
          this.utterance.copyWithin(0, this.utteranceLen - keep, this.utteranceLen);
          this.utterance.set(pcm, keep);
          this.utteranceLen = this.utterance.length;
        } else {
          // pcm is itself larger than the buffer — drop oldest, keep
          // the tail of `pcm`.
          this.utterance.set(pcm.subarray(pcm.length - this.utterance.length), 0);
          this.utteranceLen = this.utterance.length;
        }
      }
    }
    // Live transcript while the user is still speaking (spec/03
    // `audio.transcript_partial`). Fire-and-forget; never blocks the mic path.
    // Not for a note: it never re-reads its recording for live words (spec/07
    // § Dictation engines); only a streaming backend's own words are shown.
    if (!this.notePreview && this.state === 'listening' && result.event !== 'utterance_end') {
      // Per-backend: a partial costs a whole extra transcription request, so
      // only a backend that can absorb that offers one (spec/07 § Live
      // transcript).
      if (this.whisper.supportsLivePartials) this.maybeTranscribePartial();
    }
    if (result.event === 'utterance_end' && this.utteranceLen > 0) {
      this.utteranceEndTs = Date.now();
      // spec/07 mode 1: a voice NOTE never commits on VAD silence — the gesture
      // (release / ⏎) is the end-of-utterance signal. Keep the captured audio
      // buffered so `finalizeNote` (gesture commit) transcribes the whole note;
      // a VAD pause mid-note must NOT fire an SDK turn. Voice CALLS commit each
      // utterance on VAD-end as before (conversational turn-taking).
      if (this.isNote) return;
      await this.runTurn();
    }
  }

  /** Emit a call's live transcript: the utterance in progress. */
  private sendPartial(text: string): void {
    if (text.length === 0) return;
    this.deps.sendAudio({
      type: 'audio.transcript_partial',
      sessionId: this.init.sessionId,
      text,
    });
  }

  /**
   * A backend that streams (`openLiveStream`) gets the utterance's audio as it
   * arrives and its words are the live transcript. The committed transcript is
   * still the one `runTurn` reads from the whole utterance.
   */
  private openLiveStream(): void {
    this.closeLiveStream();
    if (!this.whisper.openLiveStream || this.init.surfaceKind === 'device') return;
    const seq = this.phraseSeq;
    this.liveStream = this.whisper.openLiveStream(
      (text) => {
        if (this.state !== 'listening' || seq !== this.phraseSeq || text === this.lastPartialText) {
          return;
        }
        this.lastPartialText = text;
        if (this.notePreview) this.notePreview.streamed(text);
        else this.sendPartial(text);
      },
      (message) => {
        this.deps.logger.error(
          { sessionId: this.init.sessionId, err: message },
          'voice-session: live transcript stream failed',
        );
        this.deps.sendAudio({
          type: 'audio.error',
          code: 'whisper_unavailable',
          message: `Live transcript failed: ${message}`,
          sessionId: this.init.sessionId,
        });
      },
    );
  }

  private closeLiveStream(): void {
    this.liveStream?.close();
    this.liveStream = undefined;
  }

  /** Clear interim-transcript bookkeeping at an utterance boundary. */
  private resetPartials(): void {
    this.partialAtSamples = 0;
    this.lastPartialText = '';
    this.partialsDisabledForUtterance = false;
  }

  /**
   * Transcribe the utterance captured SO FAR and emit it as
   * `audio.transcript_partial`, so the overlay shows the speaker's words live
   * (spec/03 § Audio session, spec/07 § the live transcript). Rate-limited to
   * one in flight and one per ~1 s of new audio.
   *
   * NOT sent to a `surfaceKind: 'device'` session — the firmware's wire is kept
   * byte-identical (same rule as `audio.state`), and a speaker has no overlay
   * to paint.
   */
  private maybeTranscribePartial(): void {
    if (this.init.surfaceKind === 'device') return;
    if (this.partialInFlight || this.partialsDisabledForUtterance) return;
    if (this.utteranceLen < PARTIAL_MIN_TOTAL_SAMPLES) return;
    // First partial goes as soon as there is enough audio to transcribe at all;
    // later ones wait for a meaningful amount of NEW speech.
    if (
      this.partialAtSamples > 0 &&
      this.utteranceLen - this.partialAtSamples <
        (this.whisper.livePartialStepSamples ?? PARTIAL_MIN_STEP_SAMPLES)
    ) {
      return;
    }
    this.partialAtSamples = this.utteranceLen;
    // COPY: the ring is reused (and reset by runTurn) while this await is out.
    const prefix = this.utterance.slice(0, this.utteranceLen);
    const seq = this.phraseSeq;
    this.partialInFlight = true;
    void this.whisper
      .transcribe(prefix, { priority: 'partial' })
      .then((text) => {
        const t = text.trim();
        // Stale: the utterance already ended (the final transcript owns the
        // display now) or a barge-in/new utterance reset the buffer.
        if (this.state !== 'listening' || this.utteranceLen === 0) return;
        // A later phrase has begun; this one's words are kept by closeNotePhrase.
        if (seq !== this.phraseSeq) return;
        if (t.length === 0 || t === this.lastPartialText) return;
        this.lastPartialText = t;
        this.sendPartial(t);
      })
      .catch((err: Error) => {
        // An interim transcription is an EXTRA read of audio the committed
        // path will read again; failing it must not fail the utterance.
        if (err.name === 'PartialBudgetExhaustedError') {
          // Not a fault: the backend deliberately kept provider quota in
          // reserve for the final. Skip this pass only — the next second of
          // speech tries again, and goes through as soon as the rolling
          // minute frees a slot. Stopping for the whole utterance instead
          // froze the live words about twelve seconds into any long dictation.
          this.deps.logger.debug(
            { sessionId: this.init.sessionId },
            'voice-session: partial skipped to keep STT quota for the final',
          );
          return;
        }
        // A genuine failure stops partials for this utterance rather than
        // retrying every second. The committed `transcribe` in `runTurn`
        // reports a broken STT backend as `audio.error {whisper_unavailable}`.
        this.partialsDisabledForUtterance = true;
        this.deps.logger.error(
          { sessionId: this.init.sessionId, err: err.message },
          'voice-session: interim transcript failed; partials off for this utterance',
        );
      })
      .finally(() => {
        this.partialInFlight = false;
      });
  }

  /**
   * Voice-note gesture end (spec/07 ## Voice-input modes — mode 1). A voice
   * note is a SINGLE explicit utterance bounded by the gesture: press-and-hold
   * release (or ⏎ in toggle mode) IS the end-of-utterance signal, not VAD
   * silence. The surface emits `audio.session_end { reason: 'committed' }`; the
   * audio server calls this BEFORE closing so the buffered audio is transcribed
   * and committed as exactly one user turn.
   *
   * No-op when a turn is mid-flight — so a note commits EXACTLY one turn, never
   * two. When a transcript was already produced (the dev inject seam, or a
   * streaming-STT final), commit THAT text. Otherwise transcribes whatever mic
   * audio was buffered over the whole gesture: `processTranscript`'s
   * empty-transcript guard drops a genuinely-silent capture (Groq/local return
   * '') without an SDK turn, so a stray gesture isn't a spurious turn, while a
   * real capture (even one only flushed in the final mic frame) is never lost.
   * Returns true iff a turn was run.
   */
  async finalizeNote(): Promise<boolean> {
    if (this.state === 'connecting') return false;
    // A turn is already running / mid-flight for this gesture — don't stack a
    // second one.
    if (this.state === 'transcribing' || this.state === 'thinking') return false;
    if (this.committedOnce) return false;
    this.committedOnce = true;
    // Prefer a transcript already captured (dev inject seam / streaming final)
    // over re-transcribing buffered PCM.
    const pending = this.pendingNoteTranscript;
    if (pending !== undefined) {
      this.pendingNoteTranscript = undefined;
      this.utteranceEndTs = Date.now();
      await this.processTranscript(pending, undefined);
      return true;
    }
    if (this.utteranceLen === 0) return false;
    await this.runTurn();
    return true;
  }

  /** Silero VAD has opened an utterance since the last turn was transcribed. */
  private heardSpeech = false;

  /** True once a turn has been committed in this session (voice-note guard). */
  private committedOnce = false;

  /**
   * Finalise utterance → STT → SDK → TTS → speaker.
   * Public ONLY for testing; production code drives this through onMicFrame.
   */
  async runTurn(): Promise<void> {
    this.committedOnce = true;
    this.setState('transcribing');
    // Zero-copy view into the pre-allocated utterance ring (group 14, M3).
    // Whisper backends consume synchronously — Groq builds a WAV body
    // (also zero-copy now, see whisper.ts pcm16ToWav) and the local
    // sidecar copies into a Buffer for the WS send. So sharing the view
    // is safe; no allocation needed for the merge.
    const merged = this.utterance.subarray(0, this.utteranceLen);
    this.utteranceLen = 0;
    this.resetPartials();
    this.closeLiveStream();
    // Whisper invents words ("Thank you.") for audio with no speech in it, so audio
    // Silero VAD never opened an utterance on is not sent at all.
    const heard = this.heardSpeech;
    this.heardSpeech = false;
    if (!heard) {
      this.deps.logger.warn(
        { sessionId: this.init.sessionId, samples: merged.length },
        'voice-session: Silero VAD heard no speech in the utterance; not sent to STT',
      );
      await this.processTranscript('', undefined);
      return;
    }
    // Who said it, settled from the same audio before the words are acted on.
    if (this.gate.recognising) await this.gate.identify(merged.slice());
    let transcript: string;
    const sttStarted = Date.now();
    this.deps.logger.info(
      { sessionId: this.init.sessionId, samples: merged.length },
      'voice-session: transcribing the committed utterance',
    );
    try {
      transcript = await this.whisper.transcribe(merged, { priority: 'final' });
      this.deps.logger.info(
        {
          sessionId: this.init.sessionId,
          ms: Date.now() - sttStarted,
          chars: transcript.length,
        },
        'voice-session: transcribed',
      );
    } catch (err) {
      this.deps.logger.error(
        { sessionId: this.init.sessionId, err: (err as Error).message },
        'voice-session: STT failed',
      );
      this.deps.sendAudio(
        audioErrorFor(err, 'whisper_unavailable', (err as Error).message, this.init.sessionId),
      );
      this.setState('listening');
      return;
    }
    const sttLatency =
      this.utteranceEndTs !== undefined ? Date.now() - this.utteranceEndTs : undefined;
    await this.processTranscript(transcript, sttLatency);
  }

  /**
   * Inject a transcribed utterance into this session as if the host's STT
   * pipeline had produced it on end-of-utterance (DEV/TEST seam, spec/07).
   * Routes to the session's CURRENT focus chat — so it proves focus-follow
   * re-routing — and otherwise behaves exactly like a real utterance: spoken
   * yes/no resolves a pending permission, anything else drives a real SDK turn
   * whose reply streams back as TTS. No-op if the session is not yet listening.
   */
  async injectTranscript(text: string): Promise<void> {
    if (this.state === 'connecting') return;
    // Barge-in (spec/07): an utterance arriving while the agent is mid-TTS means
    // the user spoke over it. Cut the Kokoro stream, drop buffered audio, and
    // signal the surface to flip to listening — exactly the VAD-start branch in
    // onMicFrame, but driven by the (post-STT) inject seam where there is no
    // live VAD on the mock mic. THEN process the new utterance.
    if (this.state === 'speaking') {
      this.bargedIn = true;
      this.stopPlayback();
      if (this.ttsStream) {
        await this.ttsStream.cancel();
        this.ttsStream = undefined;
      }
      this.deps.sendAudio({
        type: 'audio.barge_in',
        sessionId: this.init.sessionId,
        at: Date.now(),
      });
      this.deps.sendAudio({
        type: 'audio.tts_end',
        sessionId: this.init.sessionId,
        bargedIn: true,
      });
      this.setState('listening');
    }
    // Stream the utterance as growing `audio.transcript_partial` frames before
    // the final — exactly the per-word ticker the real streaming-Whisper path
    // emits (whisper.ts ## partial streaming, spec/07 "live STT transcript …
    // updates as the user speaks"). On the mock stack STT produces no partials,
    // so this seam reconstructs them by revealing the injected text word-by-word
    // so the surface's italic transcript region visibly updates as words arrive,
    // not just a single end-of-utterance jump.
    const words = text.split(/\s+/).filter((w) => w.length > 0);
    if (words.length > 0) {
      this.setState('transcribing');
      let acc = '';
      for (const word of words) {
        acc = acc.length === 0 ? word : `${acc} ${word}`;
        this.deps.sendAudio({
          type: 'audio.transcript_partial',
          sessionId: this.init.sessionId,
          text: acc,
        });
        // Brief inter-word delay so the surface paints each partial — fast
        // enough to feel live, slow enough to be observably incremental.
        await new Promise((r) => setTimeout(r, 60));
      }
    }
    // spec/07 mode 1: a voice NOTE is gesture-bounded — the live transcript
    // above feeds the overlay, but the turn is NOT committed until the gesture
    // end (⏎ / release → `finalizeNote`). Stash the transcript so the commit
    // can use it; Esc-cancel closes the session WITHOUT finalize, so nothing is
    // ever submitted. Committing here would let a captured-then-cancelled note
    // still fire a turn (the G5-d3 stray-turn bug). Voice calls / devices
    // commit each injected utterance immediately (conversational).
    if (this.isNote) {
      this.pendingNoteTranscript = text;
      this.setState('listening');
      return;
    }
    await this.processTranscript(text, undefined);
  }

  /**
   * Shared post-STT turn handling: emit the final transcript, then either
   * resolve a pending permission (spoken yes/no, spec/07 ## Permission prompts
   * during voice) or drive a normal SDK turn whose reply is spoken via Kokoro.
   */
  private async processTranscript(
    transcript: string,
    sttLatency: number | undefined,
  ): Promise<void> {
    // spec/07 § Session modes — `waiting` and `working` hear everything the mic
    // picks up and act on almost none of it. Unaddressed speech is reported to
    // the surface as heard-but-not-sent (so the user can see the mic is alive
    // and see why nothing happened) and then dropped here: it never reaches a
    // chat, which is what makes an open headset mic safe in a room with other
    // people in it.
    const addressed =
      !modeRequiresAddress(this.mode) ||
      transcript.length === 0 ||
      isAddressed(
        transcript,
        this.init.addressWord ?? DEFAULT_ADDRESS_WORD,
        this.followUp.sinceSpoke(),
        this.followUp.ms,
      );
    this.deps.sendAudio({
      type: 'audio.transcript_final',
      sessionId: this.init.sessionId,
      text: transcript,
      ...(sttLatency !== undefined ? { sttLatencyMs: sttLatency } : {}),
      ...(addressed ? {} : { addressed: false }),
    });
    if (transcript.length === 0) {
      this.setState('listening');
      this.permissionWaiting();
      return;
    }
    if (!addressed) {
      this.deps.logger.debug(
        { sessionId: this.init.sessionId },
        'voice-session: unaddressed utterance dropped',
      );
      this.setState('listening');
      this.permissionWaiting();
      return;
    }
    // On a shared device only the owner and the household reach the agent; a guest is told so.
    if (this.gate.acting === 'guest') {
      this.deps.logger.warn(
        { sessionId: this.init.sessionId },
        'voice-session: not passed on, the speaker is a guest',
      );
      await this.speak(
        this.gate.role === 'guest'
          ? `I don't know who is speaking, so I can't do that. ${SPEAKER_SETUP_HINT}`
          : "That was too short to tell who's speaking. Say it again as a full sentence.",
      );
      return;
    }
    // A yes or no to the permission this session asked about answers it, and is
    // not a turn (spec/07 § Permission prompts during voice).
    if (this.answerPermission(transcript)) {
      this.setState('listening');
      this.permissionWaiting();
      return;
    }
    this.turns += 1;
    this.setState('thinking');
    // A physical voice device produces a `voice-device` source carrying its
    // deviceId — this is what tags the voice-device turn `[voice • device:<id>]`
    // and drives the daemon-enforced TTS auto-route back to that device
    // (spec/06 ## Reply routing). App surfaces (web/desktop/mobile) produce a
    // `voice-app` source tagged with their surfaceKind instead.
    const speaker = this.gate.stamp();
    const from: VoiceTurnSource =
      this.init.surfaceKind === 'device' && this.init.deviceId !== undefined
        ? { kind: 'voice-device', deviceId: this.init.deviceId }
        : {
            kind: 'voice-app',
            surfaceKind: this.init.surfaceKind as 'web' | 'desktop' | 'mobile',
            sessionId: this.init.sessionId,
          };
    const source: VoiceTurnSource = speaker === undefined ? from : { ...from, speaker };
    // Stream the reply: sentences are synthesised + spoken AS the model
    // generates (spec/07 — first sentence speaks while later tokens arrive),
    // instead of waiting for the whole turn to finish. `onReplyText` feeds
    // incremental text in; endStream flushes the tail + fires the closing
    // tts_end. Barge-in still works — onMicFrame checks `state === 'speaking'`
    // (set by the first sentence's speak()) and cancels the live ttsStream.
    this.beginStream();
    // Said again if it still waits: this turn cannot start until it is answered.
    this.permissionWaiting();
    let reply: string;
    try {
      reply = await this.deps.submitUserTurn({
        chatId: this.currentChatId,
        message: transcript,
        source,
        onReplyText: (chunk) => this.onStreamText(chunk),
      });
    } catch (err) {
      const e = err as Error;
      this.deps.logger.error(
        { sessionId: this.init.sessionId, err: e.message, name: e.name },
        'voice-session: SDK turn failed',
      );
      // Sanitised: surface the error name + a fixed prefix, NOT the raw
      // message (which can leak internal state — folder paths, prompt
      // bytes, etc).
      this.deps.sendAudio({
        type: 'audio.error',
        code: 'sdk_error',
        message: `turn failed: ${e.name || 'Error'}`,
        sessionId: this.init.sessionId,
      });
      this.streamingTurn = false;
      this.setState('listening');
      return;
    }
    // Finish speaking in the background so subsequent mic frames (barge-in) are
    // processed concurrently. endStream drains the queue + speaks the fallback
    // when nothing streamed.
    this.speakPromise = this.endStream(reply).catch((err: Error) => {
      this.streamingTurn = false;
      this.deps.logger.error({ err: err.message }, 'voice-session: speak failed');
    });
  }

  /** Wait for any in-flight TTS to drain (test helper). */
  async waitForSpeakDone(): Promise<void> {
    if (this.speakPromise) await this.speakPromise;
  }

  interruptReply(): void {
    throw new Error(
      'this session does its own voice detection and is not behind the hands-free gate',
    );
  }

  answerPermission(words: string): boolean {
    return (
      this.gate.acting === 'owner' &&
      this.approval.answer(words, Math.max(0, this.playsUntil - Date.now()))
    );
  }

  permissionWaiting(): void {
    // A note is one utterance with nothing said back until it is sent.
    if (this.isNote || this.gate.role !== 'owner') return;
    if (this.askingApproval) {
      this.askAgain = true;
      return;
    }
    this.askingApproval = true;
    void this.askApproval()
      .catch((err: Error) =>
        this.deps.logger.error({ err: err.message }, 'voice-session: asking a permission failed'),
      )
      .finally(() => {
        this.askingApproval = false;
        if (!this.askAgain) return;
        this.askAgain = false;
        this.permissionWaiting();
      });
  }

  /** Say a waiting approval as a question of its own, then listen, though the chat's turn is still open. */
  private async askApproval(): Promise<void> {
    // What the agent wrote before it asked is said first.
    while (this.drainPromise) await this.drainPromise;
    // The user is talking: their words, once in, come back here.
    if (this.closed || this.heardSpeech) return;
    if (this.state === 'connecting' || this.state === 'transcribing') return;
    const waiting = this.approval.ask();
    if (!waiting) return;
    // Outside the turn's own reply: cutting the question off does not cut that, one already cut stays
    // cut, and one with no audio still counts as silent.
    const turn = { bargedIn: this.bargedIn, spoke: this.spokeAudioThisTurn };
    this.bargedIn = false;
    this.spokeAudioThisTurn = false;
    this.question = this.speak(approvalQuestion(waiting)).finally(() => {
      this.question = undefined;
    });
    await this.question;
    const cut = this.bargedIn;
    if (this.spokeAudioThisTurn && !cut) this.approval.replyEnded();
    if (cut) this.approval.replyCut({ finished: false, leftMs: 0 });
    this.bargedIn = turn.bargedIn;
    this.spokeAudioThisTurn = turn.spoke;
    if (this.streamingTurn && !cut) {
      this.deps.sendAudio({ type: 'audio.tts_end', sessionId: this.init.sessionId });
      this.settleToListening();
    }
  }

  /** The surface was told to stop playing: what it had left was not heard. */
  private stopPlayback(): void {
    this.approval.replyCut({ finished: false, leftMs: 0 });
    this.playsUntil = 0;
  }

  /** More reply audio went to the surface. */
  private noteSent(ms: number): void {
    this.playsUntil = Math.max(this.playsUntil, Date.now()) + ms;
  }

  /** Synthesise and send `text`. */
  async speak(text: string): Promise<void> {
    if (this.closed) return;
    // The mock backend's auto-reply is "[mock] echo: <prompt>" — for a hands-free
    // button-press with no spoken words the prompt is empty, so the user hears
    // nothing. Replace it with a fixed, full test sentence so a bare button press
    // in mock mode plays clean speech the user can judge by ear (no diag-speak
    // needed, so no overlapping second stream).
    // Mock backend auto-replies "[mock] echo: …" on every turn. NEVER speak it:
    // auto-speaking on a session creates a feedback loop (TTS the device's own
    // mic hears → wakeword → new session → speaks again). Suppress entirely;
    // audio tests are driven explicitly via diag-speak (__WAV__/__SINE__).
    if (text.startsWith('[mock]')) {
      this.suppressedThisTurn = true;
      this.setState('listening');
      return;
    }
    // DIAG: '__SINE__' sends a pure 48 kHz sine straight down the device WS path
    // (no Kokoro, no resample) so we can ear-test the WS→stream-buffer→feeder path
    // in isolation. Clean here ⇒ transport is fine; noisy ⇒ the WS path corrupts.
    if (text === '__SINE__' && this.init.surfaceKind === 'device') {
      this.state = 'speaking';
      const N = 48000 * 2; // 2 s @ 48 kHz
      const sine = new Int16Array(N);
      // A 200 Hz→4 kHz logarithmic SWEEP (chirp), not a pure tone. A periodic sine
      // hides sample drop/dup/reorder (a repeated cycle still sounds like the tone);
      // a sweep is non-repeating, so ANY feeder ordering/timing glitch becomes an
      // audible click/discontinuity in an otherwise smooth glide. Clean sweep ⇒ the
      // WS→buffer→feeder path is fine and the noise is in Kokoro's speech content;
      // clicky sweep ⇒ the feeder corrupts sample ordering/timing.
      // TWO simultaneous tones (440 + 660 Hz), each amplitude 6000, summed → peak
      // ~12000. A single tone (or a sweep = one freq at a time) cannot reveal
      // INTERMODULATION distortion; two tones through a nonlinearity produce sum/
      // difference products (220 Hz, 1100 Hz, …) heard as roughness/dirt. Clean ⇒
      // the path is linear and the speech noise is something else; rough ⇒ a
      // nonlinearity in the path is the "tracks-the-speech" distortion.
      // GATED tone: 440 Hz on for 150 ms, silent for 100 ms, repeating — mimics
      // speech's word/silence envelope. Continuous tones are clean; if THIS
      // crackles at the on/off edges, the fault is how the path handles
      // silence→audio transitions (amp toggling, feeder re-prime, or a DC step),
      // NOT level or frequency content.
      // Two WELL-SEPARATED tones (300 + 3300 Hz), each 6000. A nonlinearity makes
      // very audible intermodulation products (sum 3600, diff 3000, etc.). Clearly
      // rough/dirty ⇒ nonlinearity confirmed; clean two clear notes ⇒ linear.
      for (let i = 0; i < N; i++) {
        const a = Math.sin((2 * Math.PI * 300 * i) / 48000) * 6000;
        const b = Math.sin((2 * Math.PI * 3300 * i) / 48000) * 6000;
        sine[i] = Math.round(a + b);
      }
      const FRAME = 1920;
      for (let i = 0; i < N; i += FRAME) {
        this.deps.sendBinary(sine.subarray(i, Math.min(i + FRAME, N)));
        if (((i / FRAME) & 7) === 7) await new Promise((r) => setTimeout(r, 0));
      }
      this.deps.sendAudio({ type: 'audio.tts_end', sessionId: this.init.sessionId });
      this.settleToListening();
      return;
    }
    // DIAG: '__WAV__' plays a KNOWN-CLEAN human-speech recording (hey_jarvis.wav,
    // 24 kHz mono — same rate Kokoro emits) through the EXACT same host path as
    // TTS (resampleTtsTo48k → WS → device). A/B vs Kokoro: clean here ⇒ Kokoro's
    // output is the noise; noisy here ⇒ the path mangles real speech (transients/
    // silence gaps) and Kokoro is not to blame.
    if (text === '__WAV__' && this.init.surfaceKind === 'device') {
      this.state = 'speaking';
      const fs = await import('fs');
      const buf = fs.readFileSync('.tmp/f1-prov/hey_jarvis.wav');
      // Skip the 44-byte WAV header; the rest is 24 kHz mono PCM16 LE.
      const pcm24 = new Int16Array(buf.byteLength >>> 1);
      for (let i = 0; i < pcm24.length; i++) pcm24[i] = buf.readInt16LE(i * 2);
      const speech24 = pcm24.subarray(22); // 44 bytes / 2 = 22 samples of header
      const out48 = resampleTtsTo48k(speech24);
      const FRAME = 1920;
      for (let i = 0; i < out48.length; i += FRAME) {
        this.deps.sendBinary(out48.subarray(i, Math.min(i + FRAME, out48.length)));
        if (((i / FRAME) & 7) === 7) await new Promise((r) => setTimeout(r, 0));
      }
      this.deps.sendAudio({ type: 'audio.tts_end', sessionId: this.init.sessionId });
      this.settleToListening();
      return;
    }
    this.setState('speaking');
    // A streamed turn owns `bargedIn` for its whole span (set once in
    // beginStream); a single-shot speak() resets it here.
    if (!this.streamingTurn) this.bargedIn = false;
    const ttsStart = Date.now();
    let stream: TtsSynthesis;
    try {
      // A turn in a conversation wants its first audio fast; a one-off
      // announcement (a house speaker, a spoken briefing) wants quality.
      stream = await this.deps.tts.synthesize(text, this.deps.getTtsVoice?.(), {
        purpose: this.streamingTurn || this.init.role === 'voice-call' ? 'live' : 'announce',
      });
    } catch (err) {
      this.deps.sendAudio(
        audioErrorFor(err, 'tts_unavailable', (err as Error).message, this.init.sessionId),
      );
      // Single-shot: settle to listening here. Streamed: let endStream finalise
      // (it still fires one tts_end / 'listening' for the whole turn).
      if (!this.streamingTurn) this.setState('listening');
      return;
    }
    this.ttsStream = stream;
    let firstFrameLatency: number | undefined;
    // Count what actually left for the surface. A synthesis that yields no
    // audio at all is a FAILURE, not a quiet success — it must never be
    // reported as a clean `audio.tts_end` with nothing before it.
    let framesSent = 0;
    const isDevice = this.init.surfaceKind === 'device';
    // The physical voice DEVICE's speaker bus is clocked at 48 kHz, so it must be
    // fed 48 kHz PCM. We collect the whole Kokoro utterance (24 kHz) and resample
    // it ONCE, cleanly, to 48 kHz after synthesis — a single full-utterance
    // resample avoids the per-chunk FIR boundary clicks a streaming resample
    // would add, and replaces the old lossy 24→16 (host) + crude 16→48 (device)
    // chain that produced harsh imaging. Web/mobile decode native 24 kHz.
    const device24Chunks: Int16Array[] = [];
    try {
      for await (const chunk of stream.iterator) {
        if (this.bargedIn) break;
        if (chunk.first) {
          firstFrameLatency = Date.now() - ttsStart;
        }
        if (isDevice) {
          device24Chunks.push(chunk.pcm);
          continue;
        }
        this.deps.sendAudio({
          type: 'audio.tts_chunk',
          sessionId: this.init.sessionId,
          samples: chunk.pcm.length,
          ...(firstFrameLatency !== undefined && chunk.first
            ? { firstFrameLatencyMs: firstFrameLatency }
            : {}),
        });
        this.deps.sendBinary(chunk.pcm);
        this.noteSent(chunk.pcm.length / 24);
        framesSent++;
      }
      if (isDevice && !this.bargedIn && device24Chunks.length > 0) {
        let total = 0;
        for (const c of device24Chunks) total += c.length;
        const all24 = new Int16Array(total);
        let off = 0;
        for (const c of device24Chunks) {
          all24.set(c, off);
          off += c.length;
        }
        const out48 = resampleTtsTo48k(all24);
        // Peak-normalize quiet Kokoro utterances UP to a safe ceiling (-0.4 dBFS)
        // so replies are consistently audible. Only ever boosts (g>1), never
        // attenuates, and clamps — so it can't clip. NOTE: the old ×0.5 cut that
        // lived here was a now-DISPROVEN "analog overdrive" test; the real cause
        // of the noise was the device's I2S TX clock declared at 16 kHz on the
        // 48 kHz speaker bus (fixed in firmware 2026-06-22). No level cut needed.
        {
          let pk = 0;
          for (let i = 0; i < out48.length; i++) {
            const a = Math.abs(out48[i]!);
            if (a > pk) pk = a;
          }
          if (pk > 0) {
            const g = (0.955 * 32767) / pk;
            if (g > 1) {
              for (let i = 0; i < out48.length; i++) {
                const v = (out48[i]! * g) | 0;
                // The clamp arms below are unreachable: `pk` is the max of
                // `|out48[i]|` over every sample (measured just above), so for
                // ALL i, `|out48[i]| <= pk`, hence `|v| = |out48[i]| * g <=
                // pk * g === 0.955 * 32767 < 32767`. No sample can ever
                // exceed the ceiling this loop boosts everything toward.
                out48[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; /* v8 ignore next */
              }
            }
          }
        }
        this.deps.sendAudio({
          type: 'audio.tts_chunk',
          sessionId: this.init.sessionId,
          samples: out48.length,
          ...(firstFrameLatency !== undefined ? { firstFrameLatencyMs: firstFrameLatency } : {}),
        });
        // Send 1920-sample frames as fast as the device accepts them — NO
        // real-time pacing. The device now has a proper jitter buffer + feeder
        // task and backpressures (its stream-buffer write blocks when full →
        // backpressures this WS via TCP), so bursting simply fills its cushion.
        // Real-time pacing kept that cushion empty → the feeder hit starved/
        // partial frames → "windy" gaps. A 0 ms yield every 8 frames keeps the
        // event loop responsive without throttling delivery.
        this.noteSent(out48.length / 48);
        const FRAME = 1920;
        for (let i = 0; i < out48.length; i += FRAME) {
          if (this.bargedIn) break;
          this.deps.sendBinary(out48.subarray(i, Math.min(i + FRAME, out48.length)));
          framesSent++;
          if (((i / FRAME) & 7) === 7) await new Promise((r) => setTimeout(r, 0));
        }
      }
      // Kokoro accepted the text and then produced nothing. Silence here is
      // indistinguishable to the user from "the agent didn't answer", so say
      // so on the wire instead of closing the turn with a bare tts_end.
      if (framesSent === 0 && !this.bargedIn) {
        const message = `TTS produced no audio for ${text.length} chars of reply text`;
        this.deps.logger.error({ sessionId: this.init.sessionId, chars: text.length }, message);
        this.deps.sendAudio({
          type: 'audio.error',
          code: 'tts_unavailable',
          message,
          sessionId: this.init.sessionId,
        });
      } else if (framesSent > 0) {
        this.spokeAudioThisTurn = true;
      }
    } catch (err) {
      // The sidecar failed after accepting the text (a voice it has no pack
      // for, a crash mid-synthesis). Say why, not that nothing came out.
      this.deps.logger.error(
        { sessionId: this.init.sessionId, err: (err as Error).message },
        'kokoro synthesis failed',
      );
      this.deps.sendAudio(
        audioErrorFor(err, 'tts_unavailable', (err as Error).message, this.init.sessionId),
      );
    } finally {
      this.ttsStream = undefined;
      // A streamed sentence is NOT the end of the turn — the turn's endStream
      // fires the single closing tts_end / 'listening' once all sentences drain.
      // Only a single-shot speak() finalises here.
      if (!this.streamingTurn) {
        if (!this.bargedIn) {
          this.deps.sendAudio({
            type: 'audio.tts_end',
            sessionId: this.init.sessionId,
          });
        }
        // Bare assignment (NOT setState): `audio.tts_end` above is the surface's
        // signal that speaking finished, and it must be the LAST frame of the
        // turn (surfaces map tts_end → listening). Emitting an audio.state here
        // would trail tts_end and muddy that contract.
        this.settleToListening();
      }
    }
  }

  // --- streaming-TTS turn (spec/07 § Voice reply) -------------------------
  // A voice reply is spoken sentence-by-sentence AS the model generates it: the
  // host feeds reply text in via `onStreamText`, complete sentences are split
  // off, markdown-stripped, and synthesised in order while later text is still
  // arriving. `endStream` flushes the trailing partial and fires the single
  // closing tts_end. If the backend never streamed (no `onStreamText`), the
  // caller speaks the full reply as a fallback.

  private beginStream(): void {
    this.streamingTurn = true;
    this.bargedIn = false;
    this.speechBuffer = '';
    this.speakQueue = [];
    this.drainPromise = undefined;
    this.spokeThisTurn = false;
    this.spokeAudioThisTurn = false;
    this.suppressedThisTurn = false;
  }

  /** Feed a chunk of streamed reply text; speak whole sentences as they form. */
  onStreamText(chunk: string): void {
    if (!this.streamingTurn || this.bargedIn) return;
    this.speechBuffer += chunk;
    const { sentences, rest } = extractSentences(this.speechBuffer);
    this.speechBuffer = rest;
    for (const s of sentences) this.enqueueSpeech(s);
  }

  private enqueueSpeech(sentence: string): void {
    const spoken = stripMarkdownForSpeech(sentence);
    if (!spoken) return;
    this.speakQueue.push(spoken);
    if (!this.drainPromise) this.drainPromise = this.drainSpeech();
  }

  /** Serially synthesise queued sentences so they play in order, once each. */
  private async drainSpeech(): Promise<void> {
    try {
      while (this.speakQueue.length > 0 && !this.bargedIn) {
        const next = this.speakQueue.shift()!;
        this.spokeThisTurn = true;
        // A question about a permission is said whole, not over.
        while (this.question) await this.question;
        await this.speak(next);
        if (this.approval.open) this.approval.replyEnded();
      }
    } finally {
      this.drainPromise = undefined;
    }
  }

  /**
   * Finish a streamed turn: flush the trailing partial sentence, wait for the
   * queue to drain, fall back to the full reply if nothing streamed, then fire
   * the single closing tts_end and return to listening. The finalise runs in a
   * `finally` so a mid-stream synth throw still closes the turn cleanly (one
   * tts_end, back to 'listening') rather than stranding the state on 'speaking'.
   */
  private async endStream(fullReply: string): Promise<void> {
    try {
      const tail = this.speechBuffer.trim();
      this.speechBuffer = '';
      if (tail && !this.bargedIn) this.enqueueSpeech(tail);
      // Drain whatever is queued (enqueueSpeech may have (re)started it). Errors
      // are already surfaced per-sentence (audio.error); don't let them abort
      // the turn's finalise below.
      while (this.drainPromise) {
        try {
          await this.drainPromise;
        } catch {
          /* per-sentence synth failure — finalise anyway */
        }
      }
      // A backend that never streamed deltas leaves nothing spoken — speak the
      // whole reply now so the user still hears the answer.
      if (!this.spokeThisTurn && !this.bargedIn) {
        const spoken = stripMarkdownForSpeech(fullReply);
        if (spoken) {
          this.spokeThisTurn = true;
          await this.speak(spoken);
          if (this.approval.open) this.approval.replyEnded();
        }
      }
    } finally {
      // Close the turn: one tts_end for the whole reply (unless a barge-in
      // already sent its own), then 'listening'. Mirrors single-shot speak().
      this.streamingTurn = false;
      // NO SILENT FAILURES (CLAUDE.md): a turn that reached here without a
      // barge-in, without deliberate suppression, and without a single PCM
      // frame going out has lost its reply somewhere between the chat pipeline
      // and Kokoro. Say so on the wire — a bare `tts_end` with nothing before
      // it is indistinguishable from a working session that had nothing to say.
      if (!this.bargedIn && !this.spokeAudioThisTurn && !this.suppressedThisTurn) {
        const message =
          fullReply.trim().length === 0
            ? 'voice turn produced no assistant reply text — nothing to speak'
            : 'voice turn produced reply text but no TTS audio reached the surface';
        this.deps.logger.error(
          { sessionId: this.init.sessionId, replyChars: fullReply.length },
          message,
        );
        this.deps.sendAudio({
          type: 'audio.error',
          code: 'sdk_error',
          message,
          sessionId: this.init.sessionId,
        });
      }
      if (!this.bargedIn) {
        this.deps.sendAudio({ type: 'audio.tts_end', sessionId: this.init.sessionId });
      }
      this.settleToListening();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.followUp.close();
    // Ends the reply the way a barge-in does: the rest of the queue, the full-reply
    // fallback and the turn's closing frames all stand down.
    this.bargedIn = true;
    this.speakQueue = [];
    this.closeLiveStream();
    if (this.ttsStream) {
      await this.ttsStream.cancel();
      this.ttsStream = undefined;
    }
  }
}

// --- helpers --------------------------------------------------------------

/**
 * 24 kHz → 48 kHz clean 2x upsampler for the physical voice DEVICE.
 *
 * The HA Voice PE speaker I2S bus is clocked at 48 kHz (the ESP TX is a slave),
 * so the device must be fed 48 kHz PCM. We do ONE clean resample here (full DSP
 * on the host) instead of the old lossy chain (24→16 with aliasing on the
 * host, then a crude 16→48 linear upsample on the device that left harsh
 * imaging "static"). Method: zero-stuff (insert a zero between samples) then a
 * 63-tap linear-phase windowed-sinc (Kaiser β=8, cutoff 11 kHz) low-pass, gain
 * x2 to compensate the zero-stuffing. Validated against scipy resample_poly:
 * <1% energy above 12 kHz (no imaging), whisper transcribes the output exactly.
 */
const FIR_24_48: readonly number[] = [
  0.00002924, -0.00008088, -0.00017301, 0.0001855, 0.00054244, -0.00022845, -0.00126532, 0.0,
  0.00242328, 0.00084601, -0.00396519, -0.00277322, 0.00560817, 0.00629355, -0.00674963,
  -0.01185055, 0.00641098, 0.01967628, -0.00321507, -0.02965774, -0.00464804, 0.04125492,
  0.01962257, -0.05350607, -0.04564495, 0.06513599, 0.09159268, -0.07475539, -0.18929228,
  0.08111193, 0.62873119, 0.91668213, 0.62873119, 0.08111193, -0.18929228, -0.07475539, 0.09159268,
  0.06513599, -0.04564495, -0.05350607, 0.01962257, 0.04125492, -0.00464804, -0.02965774,
  -0.00321507, 0.01967628, 0.00641098, -0.01185055, -0.00674963, 0.00629355, 0.00560817,
  -0.00277322, -0.00396519, 0.00084601, 0.00242328, 0.0, -0.00126532, -0.00022845, 0.00054244,
  0.0001855, -0.00017301, -0.00008088, 0.00002924,
];

/**
 * `resampleTtsTo48k` for a stream of chunks: hosted engines send 24 kHz audio
 * in small pieces, and resampling each piece on its own would put an edge at
 * every boundary. This keeps the last input samples and holds back the last
 * few output samples (under 1 ms) until the next piece supplies what they need.
 */
export class StreamingUpsampler48k {
  private tail = new Int16Array(0);
  private static readonly KEEP = 32; // input samples kept across pieces
  private static readonly HOLD = 32; // output samples held back

  push(pcm24: Int16Array): Int16Array {
    const combined = new Int16Array(this.tail.length + pcm24.length);
    combined.set(this.tail, 0);
    combined.set(pcm24, this.tail.length);
    const up = resampleTtsTo48k(combined);
    const from = Math.max(0, this.tail.length * 2 - StreamingUpsampler48k.HOLD);
    const to = Math.max(from, up.length - StreamingUpsampler48k.HOLD);
    this.tail = combined.slice(Math.max(0, combined.length - StreamingUpsampler48k.KEEP));
    return up.slice(from, to);
  }
}

export function resampleTtsTo48k(pcm24: Int16Array): Int16Array {
  const N = pcm24.length;
  const M = N * 2; // 2x upsample
  const T = FIR_24_48.length; // 63
  const half = (T - 1) >> 1; // 31
  const out = new Int16Array(M);
  // Linear-phase symmetric FIR convolution over the zero-stuffed signal. The
  // zero-stuffed sample at index i is pcm24[i/2] when i is even, else 0 — so we
  // only sum the even-index (non-zero) contributions.
  for (let i = 0; i < M; i++) {
    let acc = 0;
    // out[i] = sum_j upsampled[i + half - j] * h[j]; upsampled[idx] nonzero iff idx even.
    for (let j = 0; j < T; j++) {
      const idx = i + half - j;
      if (idx < 0 || idx >= M || (idx & 1) !== 0) continue;
      acc += pcm24[idx >> 1]! * FIR_24_48[j]!;
    }
    out[i] = acc > 32767 ? 32767 : acc < -32768 ? -32768 : Math.round(acc);
  }
  return out;
}
