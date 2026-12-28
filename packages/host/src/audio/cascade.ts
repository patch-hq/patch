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
import type { AudioSessionMode, SpeechToTextEngine } from '@patch/wire/audio';
import { defaultTtsVoice, modeRequiresAddress } from '@patch/wire/audio';
import type { TtsBackendId } from '@patch/wire';
import type { Vad } from './vad.js';
import type { WhisperBackend, LiveTranscriptStream } from './whisper.js';
import type { TtsBackend, TtsReply } from './tts.js';
import type { TurnDetector } from './smartTurn.js';
import { SMART_TURN_SAMPLE_RATE } from './smartTurn.js';
import { FollowUpWindow } from './follow-up.js';
import { TURN_COMPLETE } from '@patch/wire/smart-turn';
import type { SessionInit, SessionState } from './session.js';
import { DEFAULT_ADDRESS_WORD, isAddressed } from '@patch/wire/audio';
import type { VoiceTurnWriter } from './voice-session-like.js';
import {
  addTokens,
  GROQ_MIN_BILLED_SECONDS,
  ZERO_TOKENS,
  type EngineCosting,
  type EngineTokens,
} from './voiceCost.js';
import { END_CALL_TOOL_NAME, heardPart, isNoiseTranscript } from './voiceAgent.js';
import type { DeclaredTool } from './voiceAgentCall.js';
import { audioErrorFor, ProviderLimitError } from './providerLimits.js';
import { ProviderRefusal } from './providerRefusal.js';
import { extractSentences, stripMarkdownForSpeech } from './speechText.js';
import type { ChatMessage, CascadeModel, ModelToolCall } from './cascade-model.js';
import type { VoiceProvider } from './toolSchemas.js';
import type { CallDeps, EngineAdapter } from './engineAdapter.js';
import { VoiceCall } from './voiceCall.js';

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

export interface CascadeDeps extends CallDeps {
  sendBinary: (pcm: Int16Array) => void;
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

export class CascadeAdapter implements EngineAdapter {
  readonly label = 'cascade';
  readonly errorCode = 'local_unavailable';
  private readonly init: SessionInit;
  private readonly d: CascadeDeps;
  private readonly now: () => number;
  private readonly vad: Vad;
  private readonly followUp: FollowUpWindow;
  /** Mic frames are handled one at a time, in order. */
  private chain: Promise<void> = Promise.resolve();
  private preroll: Int16Array[] = [];
  private prerollMs = 0;
  private inSpeech = false;
  private utterance: Int16Array[] = [];
  private utteranceMs = 0;
  /** How far into the utterance the VAD last heard speech. */
  private speechEndMs = 0;
  private vadEndedAt = 0;
  private liveStream?: LiveTranscriptStream;
  private lastPartial = '';
  /** The user's words this utterance, in the chat once they are for Patch. */
  private userTurn?: VoiceTurnWriter;
  /** Silence since the VAD ended the utterance, while Smart Turn decides whether it is over. */
  private pausedMs: number | null = null;
  private pauseChecking = false;
  private nextPauseCheckMs = 0;
  private vadEventCount = 0;
  private system = '';
  private history: ChatMessage[] = [];
  private tools: DeclaredTool[] = [];
  private voice: string | undefined;
  private hangingUp = false;
  private phase: Phase = 'idle';
  private turnQueue: Array<() => Promise<void>> = [];
  private abort = new AbortController();
  private speech?: TtsReply;
  private utteranceEndedAt = 0;
  private firstAudioLogged = false;
  private overReply: { ms: number; peak: number; maxProb: number; voicedMs: number } | null = null;
  private tokens: EngineTokens = ZERO_TOKENS;
  private sttRequests = 0;
  private sttSeconds = 0;
  private sttBilled = 0;
  private ttsChars = 0;
  private ttsModel: string | undefined;
  private ttsSamples = 0;

  constructor(
    private readonly host: VoiceCall,
    deps: CascadeDeps,
  ) {
    this.init = host.init;
    this.d = deps;
    this.now = host.now;
    this.followUp = new FollowUpWindow({
      ms: (this.init.followUpSeconds ?? 0) * 1000,
      send: (seconds) =>
        deps.sendAudio({ type: 'audio.follow_up', sessionId: this.init.sessionId, seconds }),
      now: this.now,
    });
    this.vad = deps.makeVad();
  }

  private get call(): VoiceCall['call'] {
    return this.host.call;
  }

  private get state(): SessionState {
    return this.host.getState();
  }

  private get mode(): AudioSessionMode {
    return this.host.getMode();
  }

  private get closed(): boolean {
    return this.host.closed;
  }

  private setState(next: SessionState): void {
    this.host.setState(next);
  }

  private log(event: string, fields: Record<string, unknown> = {}): void {
    this.host.log(event, fields);
  }

  vadEvents(): number {
    return this.vadEventCount;
  }

  stateChanged(next: SessionState): void {
    this.followUp.setSpeaking(next === 'speaking');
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

  async open(): Promise<void> {
    // A cold speech-to-text engine loads while the call opens, not in the user's first silence.
    void this.d.stt.warm?.().catch((err: Error) => this.stageFailed('whisper_unavailable', err));
    this.voice = this.d.voice ?? (await this.defaultVoice());
    this.system = this.host.instructions(await this.host.readChat());
    this.declareTools();
    this.log('instructions', { chars: this.system.length, instructions: this.system });
    if (this.closed) return;
    this.host.markReady();
  }

  openFailed(err: Error): string {
    this.log('failed to start', { err: err.message });
    return `Local voice could not start: ${err.message}`;
  }

  speakAbout(text: string): void {
    this.enqueue(async () => {
      this.addHistory({ role: 'user', content: text });
      await this.respond({ relay: true });
    });
  }

  reloadTools(): null {
    this.declareTools();
    return null;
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
    this.tools = this.host.declareTools({ provider: this.d.modelProvider });
  }

  isIdle(): boolean {
    // The voice has said goodbye and called end_call: it is quiet once nothing more is being spoken.
    if (this.hangingUp) return this.speech === undefined;
    return (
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
      this.host.failure.dieLimit(err.limit);
      return;
    }
    this.d.sendAudio(audioErrorFor(err, code, message, this.init.sessionId));
  }

  // --- mic: VAD, utterances, barge-in ----------------------------------------

  /** The frame is a caller-owned view: copied now, before anything awaits. */
  takeMic(pcm: Int16Array): (() => Promise<void>) | null {
    if (!this.host.live) return null;
    const copy = pcm.slice();
    return () => {
      this.chain = this.chain
        .then(() => this.step(copy))
        .catch((err: Error) => {
          this.stageFailed('local_unavailable', err);
        });
      return this.chain;
    };
  }

  private async step(frame: Int16Array): Promise<void> {
    if (!this.host.live) return;
    const ms = (frame.length / 16000) * 1000;
    const r = await this.vad.feed(frame, ms);
    if (r.event !== null) this.vadEventCount += 1;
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
    return this.phase === 'responding' || this.host.replies.anyPlaying();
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
    this.host.countTurn();
    const written = turn ?? this.d.timeline.beginTurn(this.call.chatId, 'user');
    written.set(text);
    written.finish();
    this.d.sendAudio({ type: 'audio.transcript_final', sessionId: this.init.sessionId, text });
    // A spoken yes / no answers a waiting permission (spec/07 § Permission prompts during voice).
    if (this.host.answerPermission(text)) {
      // Kept for the model to know of, and answered by nobody.
      this.addHistory({ role: 'user', content: text });
      this.setState('listening');
      this.call.flush();
      return;
    }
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
    if (call.name === END_CALL_TOOL_NAME) this.hangingUp = true;
    const { result } = await this.host.callTool(call.name, args);
    this.log(`tool answered (${call.name})`, { chars: result.length, result });
    return result;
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

  private finishReply(): void {
    this.host.replies.finish();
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
          if (!this.firstAudioLogged) {
            this.firstAudioLogged = true;
            this.log('first audio', {
              ms: this.now() - this.utteranceEndedAt,
              ttsMs: firstSaidAt === undefined ? null : this.now() - firstSaidAt,
              engine: this.d.ttsBackend,
            });
          }
          this.ttsSamples += chunk.pcm.length;
          this.host.playChunk(chunk.pcm);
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
        const reply = this.host.replies.spoken();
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
    // The surface is told of a barge-in only when reply audio has reached it.
    if (this.host.replies.audible()) this.host.announceBargeIn();
    const cut = this.host.replies.cut();
    if (cut) {
      // The model's own record of the reply is what the user heard of it.
      const last = this.history[this.history.length - 1];
      if (last?.role === 'assistant' && typeof last.content === 'string') {
        last.content = heardPart(last.content, cut.heardMs, cut.audioMs);
      }
    }
  }

  // --- the dev/test seams and the rest of the interface ------------------------

  async injectTranscript(text: string): Promise<void> {
    if (!this.host.live) return;
    if (this.phase === 'responding') this.bargeIn();
    await this.userSaid(text);
  }

  interruptReply(): never {
    throw new Error(
      'the Local pipeline runs its own voice detection and is not behind the hands-free gate',
    );
  }

  async speak(text: string): Promise<void> {
    if (!this.host.live) return;
    const speech = this.openSpeech(this.abort.signal);
    speech.say(text);
    speech.end();
    await speech.done;
    this.finishReply();
  }

  async close(): Promise<void> {
    this.followUp.close();
    // End stops at once: no more audio, no more model, no more speech to text.
    this.abort.abort();
    void this.speech?.cancel();
    this.liveStream?.close();
    this.turnQueue = [];
    await this.chain.catch(() => undefined);
    this.flushMicOverReply('closed');
    await this.vad.close().catch(() => undefined);
  }
}

export function openCascadeCall(init: SessionInit, deps: CascadeDeps): VoiceCall<CascadeAdapter> {
  return new VoiceCall(init, deps, (host) => new CascadeAdapter(host, deps));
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
