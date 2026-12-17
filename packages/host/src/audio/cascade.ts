// The Local voice agent (spec/07 § The voice agent): a cascade the host runs,
// for a call whose provider is `local`. Speech to text, a text model with tool
// calling and text to speech, each the engine the account chose in
// `voiceAgent.setups.local`, behave as one voice agent: the same start context,
// tools, hand-offs, pushes, barge-in, call lines, live cost and provider-limit
// errors as Gemini, OpenAI and ElevenLabs, because the chat side is the shared
// VoiceAgentCall (voiceAgentCall.ts) and only the engine under it differs.
//
// A turn:
//   mic → VAD (utterance start/end; Smart Turn decides a pause is the end when
//   the host has it) → speech to text on the whole utterance → the text model,
//   streamed → each finished sentence → the reply's text to speech → the surface.
// Each model round speaks through one TtsReply, opened as the round starts so an
// engine's connection is up before the first words: the first sentence is spoken
// while the model is still writing the rest. The
// user speaking over a reply is the VAD's utterance start: speech stops at once,
// the model's request is aborted and the chat keeps what was heard.
//
// NO FALLBACK: a stage that fails says so (`audio.error`) and never hands the
// turn to another engine; an engine out of credits ends the call as it does on
// every provider.

import type { Logger } from 'pino';
import type {
  AudioEvent,
  AudioSessionMode,
  SpeechToTextEngine,
  VoiceHandoff,
} from '@patch/wire/audio';
import { defaultTtsVoice, modeRequiresAddress } from '@patch/wire/audio';
import { providerLimitMessage, type HostVoiceLimit, type TtsBackendId } from '@patch/wire';
import type { Vad } from './vad.js';
import type { WhisperBackend, LiveTranscriptStream } from './whisper.js';
import type { TtsBackend, TtsReply } from './tts.js';
import type { TurnDetector } from './smartTurn.js';
import { SMART_TURN_SAMPLE_RATE } from './smartTurn.js';
import { FollowUpWindow } from './follow-up.js';
import { TURN_COMPLETE } from '@patch/wire/smart-turn';
import type { SessionInit, SessionState } from './session.js';
import { DEFAULT_ADDRESS_WORD, isAddressed } from '@patch/wire/audio';
import type { VoiceSessionLike, VoiceTimeline, VoiceTurnWriter } from './voice-session-like.js';
import { SpokenReply, unspokenOf } from './spokenReply.js';
import {
  addTokens,
  GROQ_MIN_BILLED_SECONDS,
  ZERO_TOKENS,
  type EngineCosting,
  type EngineTokens,
} from './voiceCost.js';
import {
  END_CALL_TOOL_NAME,
  heardPart,
  isNoiseTranscript,
  voiceAgentInstructions,
  type VoiceAgentLink,
} from './voiceAgent.js';
import { VoiceAgentCall, type DeclaredTool } from './voiceAgentCall.js';
import type { VoiceToolbox } from './voiceTools.js';
import { audioErrorFor, limitAudioError, ProviderLimitError } from './providerLimits.js';
import { ProviderRefusal } from './providerRefusal.js';
import { extractSentences, stripMarkdownForSpeech } from './speechText.js';
import { ChatLookupError } from './chatLookup.js';
import {
  MANAGER_QUICK_TOOLS,
  MANAGER_QUICK_TOOL_NAMES,
  managerHostedInstruction,
  type ManagerVoiceTools,
} from './managerVoice.js';
import type { ChatMessage, CascadeModel, ModelToolCall } from './cascade-model.js';
import type { VoiceProvider } from './toolSchemas.js';

/** Audio kept from before the VAD fires, so the first word is not clipped. */
const PREROLL_MS = 400;
/** A frame the VAD scores at least this is speech, for where an utterance's speech ends. */
const SPEECH_PROB = 0.5;
/** Audio kept after the last speech, so the final word is not clipped. The rest of the pause is not sent. */
const END_PAD_MS = 200;
/** An utterance this long with no end is cut off rather than held for ever. */
const MAX_UTTERANCE_MS = 60_000;
/** With Smart Turn, how long a pause that sounds unfinished is waited out before it is the end anyway. */
const MAX_PAUSE_MS = 2_000;
/** With Smart Turn, how often a pause that sounds unfinished is asked about again. */
const PAUSE_RECHECK_MS = 400;
/** Rounds of tool calls one reply may take before it is stopped as a loop. */
const MAX_TOOL_ROUNDS = 6;

export interface CascadeDeps {
  logger: Logger;
  sendAudio: (ev: AudioEvent) => void;
  sendBinary: (pcm: Int16Array) => void;
  timeline: VoiceTimeline;
  link: VoiceAgentLink;
  toolbox: VoiceToolbox;
  /** What the call is told beyond the voice instructions, before the tone. */
  extra?: string[];
  instructions: string;
  tone?: string;
  handoff?: VoiceHandoff;
  /** Set only on a call to the Manager (spec/07 § A call to the Manager). */
  manager?: ManagerVoiceTools;
  makeVad: () => Vad;
  /** Speech to text: the engine chosen in `setups.local.stt`. */
  stt: WhisperBackend;
  sttEngine: SpeechToTextEngine;
  /** Text to speech: the engine chosen in `setups.local.tts`, and its voice. */
  tts: TtsBackend;
  ttsBackend: TtsBackendId;
  voice?: string;
  /** The text model: its provider (which names the tool schemas it takes) and id. */
  model: CascadeModel;
  modelProvider: VoiceProvider;
  modelId: string;
  /** The model runs on the account's Claude subscriptions: its tokens are counted, never priced. */
  subscription?: boolean;
  /** Smart Turn, when this host has it: a pause that sounds unfinished is waited out. */
  turnDetector?: TurnDetector | null;
  onFatal?: (message: string) => void;
  now?: () => number;
}

type Phase = 'idle' | 'responding';

type StageCode = 'whisper_unavailable' | 'local_unavailable' | 'tts_unavailable';

/** A failure already attributed to the stage that had it. */
class StageError extends Error {
  constructor(
    readonly code: StageCode,
    readonly reason: unknown,
  ) {
    super((reason as Error).message);
  }
}

export class CascadeSession implements VoiceSessionLike {
  private readonly init: SessionInit;
  private readonly d: CascadeDeps;
  private readonly now: () => number;
  private readonly call: VoiceAgentCall;
  private readonly vad: Vad;
  private mode: AudioSessionMode;
  private state: SessionState = 'connecting';
  private closed = false;
  private fatal = false;
  private readonly followUp: FollowUpWindow;
  // --- mic ---
  private chain: Promise<void> = Promise.resolve();
  private preroll: Int16Array[] = [];
  private prerollMs = 0;
  private inSpeech = false;
  private utterance: Int16Array[] = [];
  private utteranceMs = 0;
  /** How far into the utterance the last speech frame ends. */
  private speechEndMs = 0;
  /** When the VAD last reported the end of speech, for how long the turn waited to be sure. */
  private vadEndedAt = 0;
  private liveStream?: LiveTranscriptStream;
  private lastPartial = '';
  /** The utterance being spoken, in the chat from its first words (once they are for Patch). */
  private userTurn?: VoiceTurnWriter;
  /** The VAD has reported the end: we wait for Smart Turn (when present) to say the user has finished. */
  private pausedMs: number | null = null;
  private pauseChecking = false;
  private nextPauseCheckMs = 0;
  private micFrames = 0;
  private micSamples = 0;
  private vadEvents = 0;
  private turns = 0;
  // --- the conversation with the model ---
  private system = '';
  private history: ChatMessage[] = [];
  private tools: DeclaredTool[] = [];
  private ready = false;
  /** The voice speech is made in: the one chosen, else the engine's default, settled when the call connects. */
  private voice: string | undefined;
  /** The voice called end_call: the goodbye it said is the last thing this call speaks. */
  private hangingUp = false;
  private phase: Phase = 'idle';
  /** What to answer next, in order: the user's utterances and pushes that arrived during a reply. */
  private turnQueue: Array<() => Promise<void>> = [];
  private abort = new AbortController();
  /** The reply being spoken, while its speech is open. */
  private speech?: TtsReply;
  private reply?: SpokenReply;
  private lastReply?: SpokenReply;
  /** Audio of the reply being spoken that was sent to the surface. */
  private replySamples = 0;
  private utteranceEndedAt = 0;
  private firstAudioLogged = false;
  /** What the mic carried while a reply could be heard: why a barge-in did or did not happen. */
  private overReply: { ms: number; peak: number; maxProb: number; voicedMs: number } | null = null;
  // --- cost ---
  private tokens: EngineTokens = ZERO_TOKENS;
  private sttRequests = 0;
  private sttSeconds = 0;
  private sttBilled = 0;
  private ttsChars = 0;
  /** The model the replies were spoken by, where the engine says (its price depends on it). */
  private ttsModel: string | undefined;
  private ttsSamples = 0;
  private readonly startedAt: number;

  constructor(init: SessionInit, deps: CascadeDeps) {
    this.init = init;
    this.d = deps;
    this.now = deps.now ?? Date.now;
    this.followUp = new FollowUpWindow({
      ms: (init.followUpSeconds ?? 0) * 1000,
      send: (seconds) =>
        deps.sendAudio({ type: 'audio.follow_up', sessionId: init.sessionId, seconds }),
      now: this.now,
    });
    this.startedAt = this.now();
    this.mode = init.mode ?? 'call';
    this.vad = deps.makeVad();
    this.call = new VoiceAgentCall({
      link: deps.link,
      sessionId: init.sessionId,
      chatId: init.chatId,
      source: {
        kind: 'voice-app',
        surfaceKind: init.surfaceKind as 'web' | 'desktop' | 'mobile',
        sessionId: init.sessionId,
      },
      logger: deps.logger,
      toolbox: deps.toolbox,
      sendAudio: deps.sendAudio,
      ...(init.callReason !== undefined ? { callReason: init.callReason } : {}),
    });
  }

  // --- VoiceSessionLike ------------------------------------------------------

  getMode(): AudioSessionMode {
    return this.mode;
  }
  setMode(next: AudioSessionMode): void {
    this.mode = next;
  }
  getState(): SessionState {
    return this.state;
  }
  getCurrentChatId(): string {
    return this.call.chatId;
  }
  setFocus(chatId: string): void {
    this.call.setChat(chatId);
  }
  stats() {
    return {
      micFrames: this.micFrames,
      micSeconds: Number((this.micSamples / 16000).toFixed(1)),
      vadEvents: this.vadEvents,
      turns: this.turns,
    };
  }
  async finalizeNote(): Promise<boolean> {
    return false;
  }
  unspoken(): string {
    return this.call.unspoken();
  }

  pushMessage(
    text: string,
    opts: { handoffSettled?: boolean; afterHangup?: string } = {},
  ): boolean {
    this.call.push(text, opts);
    return true;
  }
  setLine(up: boolean): void {
    this.call.setLine(up);
  }

  engineCosting(): EngineCosting {
    const billsStt = this.d.stt.costModel !== undefined;
    return {
      backend: 'cascade',
      model: this.d.modelId,
      tokens: this.tokens,
      ...(this.d.subscription ? { subscription: true as const } : {}),
      stt: billsStt
        ? {
            requests: this.sttRequests,
            audioSeconds: this.sttSeconds,
            billedSeconds: this.sttBilled,
          }
        : null,
      ...(billsStt ? { sttModel: this.d.stt.costModel! } : {}),
      tts: {
        backend: this.d.ttsBackend,
        ...(this.ttsModel !== undefined ? { model: this.ttsModel } : {}),
        characters: this.ttsChars,
        audioSeconds: this.ttsSamples / 24_000,
      },
    };
  }

  // --- start ----------------------------------------------------------------

  private setState(next: SessionState): void {
    if (this.state === next) return;
    this.state = next;
    this.followUp.setSpeaking(next === 'speaking');
    this.d.sendAudio({ type: 'audio.state', sessionId: this.init.sessionId, state: next });
  }

  private log(event: string, fields: Record<string, unknown> = {}): void {
    this.d.logger.info(
      {
        sessionId: this.init.sessionId,
        t: this.now() - this.startedAt,
        state: this.state,
        openHandoffs: this.call.openHandoffs(),
        pushes: this.call.pendingPushes(),
        ...fields,
      },
      `cascade: ${event}`,
    );
  }

  onSessionStart(): void {
    if (this.state !== 'connecting') return;
    // A cold speech-to-text engine loads while the call opens, not in the user's first silence.
    void this.d.stt.warm?.().catch((err: Error) => this.stageFailed('whisper_unavailable', err));
    void this.connect().catch((err: Error) => {
      this.log('failed to start', { err: err.message });
      this.die('local_unavailable', `Local voice could not start: ${err.message}`, err);
    });
  }

  private async connect(): Promise<void> {
    this.voice = this.d.voice ?? (await this.defaultVoice());
    const manager = this.d.manager;
    this.system = voiceAgentInstructions({
      instructions: manager
        ? managerHostedInstruction(manager.voicePrompt?.(), manager.managerPrompt?.())
        : this.d.instructions,
      extra: this.d.extra ?? [],
      ...(this.d.tone !== undefined ? { tone: this.d.tone } : {}),
      startContext: await this.call.startContext(),
    });
    await this.call.loadTools();
    this.declareTools();
    this.log('instructions', { chars: this.system.length, instructions: this.system });
    if (this.closed) return;
    this.ready = true;
    this.setState('listening');
    this.call.attach({
      speakAbout: (text) => {
        this.enqueue(async () => {
          this.addHistory({ role: 'user', content: text });
          await this.respond({ relay: true });
        });
      },
      isIdle: () => this.isIdle(),
      playbackLeftMs: () => Math.max(this.reply?.leftMs() ?? 0, this.lastReply?.leftMs() ?? 0),
      unspoken: () => unspokenOf(this.lastReply, this.reply),
      reloadTools: () => {
        this.declareTools();
        return null;
      },
    });
  }

  /** The engine's own first voice, read from its list; a list that cannot be read or is empty ends the call saying so. */
  private async defaultVoice(): Promise<string> {
    const voices = await this.d.tts.listVoices();
    const first = defaultTtsVoice(voices);
    if (first === undefined)
      throw new Error(`The ${this.d.ttsBackend} speech engine lists no voices`);
    return first.id;
  }

  private declareTools(): void {
    const manager = this.d.manager;
    this.tools = this.call.tools({
      provider: this.d.modelProvider,
      handoff: this.d.handoff ?? 'auto',
      lookBack: true,
      switchChat: true,
      ...(manager ? { quick: MANAGER_QUICK_TOOLS } : {}),
    });
  }

  private isIdle(): boolean {
    // The voice has said goodbye and called end_call: it is quiet once nothing more is being spoken.
    if (this.hangingUp) return !this.closed && this.speech === undefined;
    return (
      !this.closed &&
      this.ready &&
      this.phase === 'idle' &&
      this.turnQueue.length === 0 &&
      !this.inSpeech &&
      this.pausedMs === null &&
      this.state === 'listening'
    );
  }

  // --- failures ------------------------------------------------------------

  /** Say a stage failed. The call carries on: the next turn tries again, visibly. */
  private stageFailed(code: StageCode, failure: unknown): void {
    const stage = failure instanceof StageError ? failure : undefined;
    const err = stage ? stage.reason : failure;
    if (stage) code = stage.code;
    const message = (err as Error).message;
    this.d.logger.error(
      {
        sessionId: this.init.sessionId,
        err: message,
        code,
        ...(err instanceof ProviderRefusal ? { said: err.said } : {}),
      },
      'cascade: stage failed',
    );
    if (err instanceof ProviderLimitError) {
      this.dieLimit(err.limit);
      return;
    }
    this.d.sendAudio(audioErrorFor(err, code, message, this.init.sessionId));
  }

  private die(code: 'local_unavailable', message: string, err?: unknown): void {
    if (this.fatal || this.closed) return;
    if (err instanceof ProviderLimitError) {
      this.dieLimit(err.limit);
      return;
    }
    this.fatal = true;
    this.d.sendAudio({ type: 'audio.error', code, message, sessionId: this.init.sessionId });
    this.d.onFatal?.(message);
  }

  private dieLimit(limit: HostVoiceLimit): void {
    if (this.fatal || this.closed) return;
    this.fatal = true;
    this.d.logger.error({ sessionId: this.init.sessionId, limit }, 'cascade: out of credits');
    this.d.sendAudio(limitAudioError(limit, this.init.sessionId));
    this.d.onFatal?.(providerLimitMessage(limit));
  }

  // --- mic: VAD, utterances, barge-in ----------------------------------------

  async onMicFrame(pcm: Int16Array): Promise<void> {
    if (this.closed) return;
    this.micFrames += 1;
    this.micSamples += pcm.length;
    // The frame is a caller-owned view: copy it before anything awaits.
    const copy = pcm.slice();
    this.chain = this.chain
      .then(() => this.step(copy))
      .catch((err: Error) => {
        this.stageFailed('local_unavailable', err);
      });
    return this.chain;
  }

  private async step(frame: Int16Array): Promise<void> {
    if (this.closed || !this.ready) return;
    const ms = (frame.length / 16000) * 1000;
    const r = await this.vad.feed(frame, ms);
    if (r.event !== null) this.vadEvents += 1;
    this.noteMicOverReply(frame, ms, r.prob);
    if (r.event === 'utterance_start') {
      if (this.inSpeech) {
        // Speech resumed inside a pause: the same utterance.
        this.pausedMs = null;
      } else {
        this.beginUtterance();
      }
    }
    if (!this.inSpeech) {
      this.preroll.push(frame);
      this.prerollMs += ms;
      while (this.prerollMs - (this.preroll[0]?.length ?? 0) / 16 >= PREROLL_MS) {
        this.prerollMs -= this.preroll.shift()!.length / 16;
      }
      return;
    }
    this.utterance.push(frame);
    this.utteranceMs += ms;
    if (r.prob >= SPEECH_PROB) this.speechEndMs = this.utteranceMs;
    this.liveStream?.push(frame);
    if (r.event === 'utterance_end') {
      this.vadEndedAt = this.now();
      this.pausedMs = 0;
      this.nextPauseCheckMs = 0;
    } else if (this.pausedMs !== null) this.pausedMs += ms;
    if (this.utteranceMs >= MAX_UTTERANCE_MS) {
      await this.endUtterance();
      return;
    }
    if (this.pausedMs !== null) await this.maybeEndUtterance();
  }

  /** Whether anything of a reply can still be heard on the surface. */
  private replyAudible(): boolean {
    return (
      this.phase === 'responding' ||
      this.reply?.playing() === true ||
      this.lastReply?.playing() === true
    );
  }

  /**
   * Tracks the mic while a reply can be heard, and logs it once the reply stops: the loudest the
   * mic got and the VAD's highest speech probability. A reply the user could not cut off shows
   * here whether their voice reached the host quietly, or not at all.
   */
  private noteMicOverReply(frame: Int16Array, ms: number, prob: number): void {
    if (!this.replyAudible()) {
      this.flushMicOverReply('ended');
      return;
    }
    let peak = 0;
    for (let i = 0; i < frame.length; i++) {
      const v = Math.abs(frame[i]!);
      if (v > peak) peak = v;
    }
    const o = (this.overReply ??= { ms: 0, peak: 0, maxProb: 0, voicedMs: 0 });
    o.ms += ms;
    if (peak > o.peak) o.peak = peak;
    if (prob > o.maxProb) o.maxProb = prob;
    if (prob >= SPEECH_PROB) o.voicedMs += ms;
  }

  private flushMicOverReply(how: 'ended' | 'cut' | 'closed'): void {
    const o = this.overReply;
    if (o === null) return;
    this.overReply = null;
    this.log('mic over reply', {
      how,
      ms: Math.round(o.ms),
      micPeakDbfs: o.peak === 0 ? null : Math.round(20 * Math.log10(o.peak / 32768) * 10) / 10,
      maxSpeechProb: Math.round(o.maxProb * 100) / 100,
      voicedMs: Math.round(o.voicedMs),
    });
  }

  /** The user starts speaking: if the voice is mid-reply, that is a barge-in. */
  private beginUtterance(): void {
    this.inSpeech = true;
    this.pausedMs = null;
    this.utterance = [...this.preroll];
    this.utteranceMs = this.prerollMs;
    this.speechEndMs = this.prerollMs;
    this.preroll = [];
    this.prerollMs = 0;
    this.lastPartial = '';
    this.userTurn?.finish();
    this.userTurn = undefined;
    if (this.replyAudible()) {
      this.flushMicOverReply('cut');
      this.bargeIn();
    }
    if (this.state !== 'transcribing') this.setState('transcribing');
    this.openLiveStream();
  }

  private openLiveStream(): void {
    this.liveStream?.close();
    this.liveStream = undefined;
    if (!this.d.stt.openLiveStream) return;
    this.liveStream = this.d.stt.openLiveStream(
      (text) => {
        if (!this.inSpeech || text === this.lastPartial) return;
        this.lastPartial = text;
        this.liveWords(text);
        this.d.sendAudio({
          type: 'audio.transcript_partial',
          sessionId: this.init.sessionId,
          text,
        });
      },
      (message) =>
        this.stageFailed('whisper_unavailable', new Error(`Live transcript failed: ${message}`)),
    );
  }

  /** The words so far of the utterance, into the chat once they are for Patch. */
  private liveWords(text: string): void {
    if (this.userTurn === undefined) {
      if (modeRequiresAddress(this.mode) && !this.addressed(text)) return;
      this.userTurn = this.d.timeline.beginTurn(this.call.chatId, 'user');
    }
    this.userTurn.set(text);
  }

  private addressed(text: string): boolean {
    return isAddressed(
      text,
      this.init.addressWord ?? DEFAULT_ADDRESS_WORD,
      this.followUp.sinceSpoke(),
      this.followUp.ms,
    );
  }

  /**
   * The VAD reported the end. Without Smart Turn that is the end of the turn. With it, a pause is
   * asked about when it begins and again every {@link PAUSE_RECHECK_MS}: it is the end once the
   * speaker sounds finished, or after {@link MAX_PAUSE_MS} whatever they sound like.
   */
  private async maybeEndUtterance(): Promise<void> {
    const detector = this.d.turnDetector;
    if (!detector || this.pausedMs! >= MAX_PAUSE_MS) {
      await this.endUtterance();
      return;
    }
    if (this.pauseChecking || this.pausedMs! < this.nextPauseCheckMs) return;
    this.pauseChecking = true;
    this.nextPauseCheckMs = this.pausedMs! + PAUSE_RECHECK_MS;
    try {
      const p = await detector.probability(this.joinedUtterance());
      if (this.pausedMs !== null && p >= (this.init.turnComplete ?? TURN_COMPLETE))
        await this.endUtterance();
    } finally {
      this.pauseChecking = false;
    }
  }

  private joinedUtterance(): Int16Array {
    const total = this.utterance.reduce((n, f) => n + f.length, 0);
    const out = new Int16Array(total);
    let at = 0;
    for (const f of this.utterance) {
      out.set(f, at);
      at += f.length;
    }
    return out;
  }

  /** The user has finished: read what they said and answer it. */
  private async endUtterance(): Promise<void> {
    if (!this.inSpeech) return;
    this.inSpeech = false;
    this.pausedMs = null;
    this.liveStream?.close();
    this.liveStream = undefined;
    // Only the speech goes to the transcriber: the pause that ended the turn is not audio to read or to pay for.
    const all = this.joinedUtterance();
    const keep = Math.min(
      all.length,
      Math.ceil(((this.speechEndMs + END_PAD_MS) * SMART_TURN_SAMPLE_RATE) / 1000),
    );
    const pcm = all.subarray(0, keep);
    this.utterance = [];
    const seconds = pcm.length / SMART_TURN_SAMPLE_RATE;
    this.utteranceEndedAt = this.now();
    this.firstAudioLogged = false;
    this.setState('transcribing');
    const turn = this.userTurn;
    this.userTurn = undefined;
    await this.hear(pcm, seconds, turn);
  }

  private async hear(
    pcm: Int16Array,
    seconds: number,
    turn: VoiceTurnWriter | undefined,
  ): Promise<void> {
    let text: string;
    const sttStart = this.now();
    try {
      text = (await this.d.stt.transcribe(pcm, { priority: 'final' })).trim();
    } catch (err) {
      turn?.finish();
      this.stageFailed('whisper_unavailable', err);
      this.setState('listening');
      return;
    }
    this.sttRequests += 1;
    this.sttSeconds += seconds;
    this.sttBilled +=
      this.d.sttEngine === 'groq' ? Math.max(GROQ_MIN_BILLED_SECONDS, seconds) : seconds;
    this.log('heard', {
      ms: this.now() - sttStart,
      waitedMs: this.vadEndedAt === 0 ? null : sttStart - this.vadEndedAt,
      chars: text.length,
      seconds: Number(seconds.toFixed(1)),
    });
    if (this.closed) return;
    if (text === '' || isNoiseTranscript(text)) {
      turn?.finish();
      this.setState('listening');
      return;
    }
    await this.userSaid(text, turn);
  }

  /** A finished utterance of the user's. */
  private async userSaid(text: string, turn?: VoiceTurnWriter): Promise<void> {
    if (modeRequiresAddress(this.mode) && !this.addressed(text)) {
      // Words that were addressed as they began and no longer are stay as they were heard.
      turn?.finish();
      this.d.sendAudio({
        type: 'audio.transcript_final',
        sessionId: this.init.sessionId,
        text,
        addressed: false,
      });
      this.setState('listening');
      return;
    }
    this.turns += 1;
    const written = turn ?? this.d.timeline.beginTurn(this.call.chatId, 'user');
    written.set(text);
    written.finish();
    this.d.sendAudio({ type: 'audio.transcript_final', sessionId: this.init.sessionId, text });
    // A spoken yes / no answers a waiting permission (spec/07 § Permission prompts during voice).
    this.d.link.answerPermission(this.call.chatId, text);
    this.enqueue(async () => {
      this.addHistory({ role: 'user', content: text });
      await this.respond({ relay: false });
    });
  }

  // --- turns ---------------------------------------------------------------

  /** Replies run one at a time, in the order they were asked for. */
  private enqueue(turn: () => Promise<void>): void {
    this.turnQueue.push(turn);
    if (this.phase === 'idle') void this.drain();
  }

  private async drain(): Promise<void> {
    this.phase = 'responding';
    while (this.turnQueue.length > 0 && !this.closed) {
      const next = this.turnQueue.shift()!;
      try {
        await next();
      } catch (err) {
        if (!this.closed) this.stageFailed('local_unavailable', err);
      }
    }
    this.phase = 'idle';
    if (!this.closed) {
      // Words still being read are the next turn: the session is not quiet yet.
      if (this.state !== 'listening' && this.state !== 'transcribing' && !this.inSpeech)
        this.setState('listening');
      this.call.flush();
    }
  }

  private addHistory(m: ChatMessage): void {
    this.history.push(m);
  }

  /**
   * One reply: the model's round, its words streamed sentence by sentence into
   * speech, and each tool it calls answered, until it has nothing more to do.
   * The reply is cut short, with what was heard kept, when the user speaks.
   */
  private async respond(opts: { relay: boolean }): Promise<void> {
    this.abort = new AbortController();
    const { signal } = this.abort;
    this.setState('thinking');
    let spoke = false;
    for (let round = 0; round < MAX_TOOL_ROUNDS && !signal.aborted && !this.closed; round++) {
      const calls = await this.modelRound(signal);
      if (signal.aborted || this.closed) return;
      if (calls.spoke) spoke = true;
      if (calls.tools.length === 0) {
        this.finishReply();
        if (opts.relay && !spoke) {
          this.stageFailed(
            'local_unavailable',
            new Error('the model did not speak the hand-off result'),
          );
        }
        return;
      }
      // The chat reads in order: what the user said, what the voice said, then the hand-off.
      this.finishReply();
      for (const call of calls.tools) {
        const result = await this.runTool(call);
        if (signal.aborted || this.closed) return;
        this.addHistory({ role: 'tool', tool_call_id: call.id, content: result });
      }
    }
    if (!signal.aborted && !this.closed) {
      this.stageFailed(
        'local_unavailable',
        new Error(`the model called tools for ${MAX_TOOL_ROUNDS} rounds without answering`),
      );
    }
  }

  private async runTool(call: ModelToolCall): Promise<string> {
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = call.args.trim() === '' ? {} : JSON.parse(call.args);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw new Error('not an object');
      args = parsed as Record<string, unknown>;
    } catch {
      return `The arguments to ${call.name} were not a JSON object: ${call.args}`;
    }
    this.log('tool call', { id: call.id, name: call.name, args });
    if (this.call.handles(call.name)) {
      if (call.name === END_CALL_TOOL_NAME) this.hangingUp = true;
      const result = await this.call.runTool(call.name, args);
      this.log(`tool answered (${call.name})`, { chars: result.length, result });
      return result;
    }
    const manager = this.d.manager;
    if (manager && MANAGER_QUICK_TOOL_NAMES.has(call.name)) {
      try {
        return await manager.quick(call.name, args, {
          ...(this.init.deviceId !== undefined ? { deviceId: this.init.deviceId } : {}),
        });
      } catch (err) {
        if (!(err instanceof ChatLookupError)) {
          this.d.logger.error(
            { sessionId: this.init.sessionId, err: (err as Error).message, tool: call.name },
            'cascade: a manager tool failed',
          );
        }
        return `That failed: ${(err as Error).message}`;
      }
    }
    return `There is no tool called ${call.name}.`;
  }

  /** One request to the model: its words go to speech as sentences complete; returns the tools it called. */
  private async modelRound(
    signal: AbortSignal,
  ): Promise<{ tools: ModelToolCall[]; spoke: boolean }> {
    const messages: ChatMessage[] = [{ role: 'system', content: this.system }, ...this.history];
    let text = '';
    let buffer = '';
    let tools: ModelToolCall[] = [];
    const speech = this.openSpeech(signal);
    try {
      for await (const ev of this.d.model.stream({ messages, tools: this.tools, signal })) {
        if (signal.aborted) break;
        if (ev.type === 'text') {
          text += ev.delta;
          buffer += ev.delta;
          const { sentences, rest } = extractSentences(buffer);
          buffer = rest;
          for (const s of sentences) speech.say(s);
        } else if (ev.type === 'tool_calls') tools = ev.calls;
        else {
          this.tokens = addTokens(this.tokens, ev.tokens);
          // What the model held for this round, so cost growth shows in the log.
          this.log('context', { contextTokens: ev.tokens.textIn + ev.tokens.cachedIn });
        }
      }
      if (!signal.aborted && buffer.trim() !== '') speech.say(buffer);
      speech.end();
      await speech.done;
    } catch (err) {
      void speech.cancel();
      if (signal.aborted) return { tools: [], spoke: false };
      throw err;
    }
    if (signal.aborted) return { tools: [], spoke: false };
    this.addHistory({
      role: 'assistant',
      content: text === '' ? null : text,
      ...(tools.length > 0
        ? {
            tool_calls: tools.map((c) => ({
              id: c.id,
              type: 'function' as const,
              function: { name: c.name, arguments: c.args },
            })),
          }
        : {}),
    });
    return { tools, spoke: text.trim() !== '' };
  }

  // --- speech ---------------------------------------------------------------

  private spokenReply(): SpokenReply {
    this.reply ??= new SpokenReply(
      () => this.d.timeline.beginTurn(this.call.chatId, 'assistant'),
      this.now,
    );
    return this.reply;
  }

  private finishReply(): void {
    if (!this.reply) return;
    this.reply.end();
    this.lastReply = this.reply;
    this.reply = undefined;
    this.d.sendAudio({ type: 'audio.tts_end', sessionId: this.init.sessionId });
  }

  /**
   * Open the speech for one model round. Each sentence said goes into the chat's
   * reply as it is written and to the engine at once; the engine's audio goes to
   * the surface as it streams. `done` settles when the audio is all sent, and
   * fails as the speech stage.
   */
  private openSpeech(signal: AbortSignal): {
    say(sentence: string): void;
    end(): void;
    cancel(): Promise<void>;
    done: Promise<void>;
  } {
    let tts: TtsReply;
    try {
      tts = this.d.tts.openReply(this.voice, { purpose: 'live' });
    } catch (err) {
      throw new StageError('tts_unavailable', err);
    }
    this.speech = tts;
    if (tts.model !== undefined) this.ttsModel = tts.model;
    let firstSaidAt: number | undefined;
    const done = (async () => {
      try {
        for await (const chunk of tts.audio) {
          if (signal.aborted || this.closed) break;
          if (this.state !== 'speaking') this.setState('speaking');
          if (!this.firstAudioLogged) {
            this.firstAudioLogged = true;
            this.log('first audio', {
              ms: this.now() - this.utteranceEndedAt,
              ttsMs: firstSaidAt === undefined ? null : this.now() - firstSaidAt,
              engine: this.d.ttsBackend,
            });
          }
          this.ttsSamples += chunk.pcm.length;
          this.spokenReply().audio(chunk.pcm.length);
          this.d.sendAudio({
            type: 'audio.tts_chunk',
            sessionId: this.init.sessionId,
            samples: chunk.pcm.length,
          });
          this.d.sendBinary(chunk.pcm);
        }
      } catch (err) {
        throw new StageError('tts_unavailable', err);
      } finally {
        if (this.speech === tts) this.speech = undefined;
      }
    })();
    // Awaited by the round; a failure before then must not be an unhandled rejection.
    done.catch(() => undefined);
    return {
      say: (sentence) => {
        const spoken = stripMarkdownForSpeech(sentence);
        const reply = this.spokenReply();
        reply.append(reply.hasText() ? ` ${sentence.trim()}` : sentence.trim());
        if (spoken.trim() === '' || isNoiseTranscript(spoken)) return;
        this.ttsChars += spoken.length;
        firstSaidAt ??= this.now();
        tts.say(spoken);
      },
      end: () => tts.end(),
      cancel: () => tts.cancel(),
      done,
    };
  }

  /**
   * The user spoke over the reply, or before it began: stop it, keep what was heard. The surface is
   * told of a barge-in only when reply audio has reached it; words said while the voice is still
   * thinking cut nothing it can hear, and a device takes `barge_in` / `tts_end` as the end of a reply.
   * The caller sets the state that follows.
   */
  private bargeIn(): void {
    this.abort.abort();
    void this.speech?.cancel();
    this.turnQueue = [];
    const audible = (this.reply?.audioMs() ?? 0) > 0 || this.lastReply?.playing() === true;
    if (audible) {
      this.d.sendAudio({ type: 'audio.barge_in', sessionId: this.init.sessionId, at: this.now() });
      this.d.sendAudio({ type: 'audio.tts_end', sessionId: this.init.sessionId, bargedIn: true });
    }
    const target = this.reply ?? this.lastReply;
    this.reply = undefined;
    this.lastReply = undefined;
    if (target) {
      const heardMs = target.cut();
      if (heardMs !== null) {
        this.log('reply cut off', {
          heardMs: Math.round(heardMs),
          audioMs: Math.round(target.audioMs()),
        });
        // The model's own record of the reply is what the user heard of it.
        const last = this.history[this.history.length - 1];
        if (last?.role === 'assistant' && typeof last.content === 'string') {
          last.content = heardPart(last.content, heardMs, target.audioMs());
        }
      }
    }
  }

  // --- the dev/test seams and the rest of the interface ------------------------

  async injectTranscript(text: string): Promise<void> {
    if (this.closed || !this.ready) return;
    if (this.phase === 'responding') this.bargeIn();
    await this.userSaid(text);
  }

  interruptReply(): void {
    throw new Error(
      'the Local pipeline runs its own voice detection and is not behind the hands-free gate',
    );
  }

  async speak(text: string): Promise<void> {
    if (this.closed || !this.ready) return;
    const speech = this.openSpeech(this.abort.signal);
    speech.say(text);
    speech.end();
    await speech.done;
    this.finishReply();
  }

  async close(reason: string): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.followUp.close();
    // End stops at once: no more audio, no more model, no more speech to text.
    this.abort.abort();
    void this.speech?.cancel();
    this.liveStream?.close();
    this.turnQueue = [];
    this.call.close(reason);
    this.reply?.flush();
    this.lastReply?.flush();
    await this.chain.catch(() => undefined);
    this.flushMicOverReply('closed');
    await this.vad.close().catch(() => undefined);
    this.log('closing', { reason });
  }
}

/**
 * Smart Turn as an optional component: loaded when the first pause is asked about. A host
 * without the model says so once, in its log, and its Local calls end a turn on the VAD alone.
 */
export function optionalTurnDetector(
  load: () => Promise<TurnDetector>,
  logger: Logger,
): TurnDetector {
  let detector: Promise<TurnDetector | null> | undefined;
  return {
    async probability(pcm) {
      detector ??= load().catch((err: Error) => {
        logger.warn(
          { err: err.message },
          'cascade: no Smart Turn on this host, turns end on the VAD alone',
        );
        return null;
      });
      const d = await detector;
      // No model: the VAD's end is the end.
      return d === null ? 1 : d.probability(pcm);
    },
  };
}
