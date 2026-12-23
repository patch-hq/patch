// OpenAI Realtime as a voice agent engine (spec/07 § Voice, the `openai`
// backend, relayed by the host).
//
// The host relays the surface's mic PCM to one hosted speech-to-speech session
// over a server-side WebSocket and streams the audio back down the surface's
// audio socket, so no surface talks to OpenAI or holds a key. Everything about
// the call itself is the shared VoiceCall; this file is the Realtime protocol:
// the GA API (developers.openai.com/api/docs/guides/realtime-websocket, checked
// 2026-09-24), configured by `session.update`, mic in as
// `input_audio_buffer.append`, audio out as `response.output_audio.delta`, tool
// calls answered with a `function_call_output` item and a `response.create`.
//
// The API only takes 24 kHz PCM and surfaces send 16 kHz, so every mic frame is
// upsampled 2:3 before it is appended. Output is already the 24 kHz the surfaces
// play. In hands-free the audio server's gate holds the mic and hands this
// session only the words of an addressed utterance (`injectTranscript`).
//
// Barge-in: the reply is cut in OpenAI's own conversation with
// `conversation.item.truncate` at the point playback had reached, which also
// drops the unheard part of its transcript, and the reply written into the chat
// is cut to the same point.

import { requireKey, type KeySource } from './keySource.js';
import { prompts } from '../promptStore.js';
import { ProviderLimitError, providerLimitFrom } from './providerLimits.js';
import { isRecoverableClose } from './providerClose.js';
import { WebSocket as WsImpl, type WebSocket as WsSocket } from 'ws';
import type { AudioVideoFrameEvent } from '@patch/wire/audio';
import {
  realtimeSession,
  realtimeTool,
  realtimeUsageTokens,
  type RealtimeUsage,
} from './openai-session-config.js';
import type { DeviceVoiceDeps } from './deviceVoice.js';
import { SpeakerRecognition } from './openai-speaker.js';
import type { VoiceTurnWriter } from './voice-session-like.js';
import { addTokens, ZERO_TOKENS, type EngineCosting, type EngineTokens } from './voiceCost.js';
import type { SessionInit } from './session.js';
import {
  PASS_TO_AGENT_TOOL_NAME,
  SEND_TO_CHAT_TOOL_NAME,
  SWITCH_CHAT_TOOL_NAME,
} from './voiceAgent.js';
import type { CallCarry, DeclaredTool } from './voiceAgentCall.js';
import type { CallDeps, EngineAdapter } from './engineAdapter.js';
import { pcmFromBase64, VoiceCall } from './voiceCall.js';

function realtimeUrl(model: string): string {
  return `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`;
}

export type OpenAIWsCtor = new (url: string, opts: { headers: Record<string, string> }) => WsSocket;

export interface OpenAIRealtimeDeps extends CallDeps {
  sendBinary: (pcm: Int16Array) => void;
  onSessionEnded: (carry: CallCarry) => void;
  /** How it sounds, as `session` fields (`soundConfig` of the OpenAI engine description). */
  soundConfig?: Record<string, unknown>;
  /** OPENAI_REALTIME_API_KEY. The caller refuses to construct this without one. */
  apiKey: KeySource;
  /** Realtime model, from the voice agent setup. */
  model: string;
  transcribeModel?: string;
  voice?: string;
  /** A voice device's session: the spoken-aloud prompt and who is speaking (spec/16). */
  device?: DeviceVoiceDeps;
  /** Test seam: substitute the WebSocket constructor. */
  wsCtor?: OpenAIWsCtor;
  /** Test seam: override the connect URL. */
  wsUrl?: string;
}

interface RealtimeServerEvent {
  type: string;
  item_id?: string;
  /** `input_audio_buffer.speech_started/stopped`: ms since the session's audio began. */
  audio_start_ms?: number;
  audio_end_ms?: number;
  delta?: string;
  transcript?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  error?: { message?: string; code?: string; type?: string };
  response?: {
    status?: string;
    status_details?: { error?: { message?: string; code?: string }; reason?: string } | null;
    output?: Array<{ type?: string }>;
    usage?: RealtimeUsage;
  };
}

/**
 * Upsample 16 kHz PCM16 to 24 kHz (ratio 3:2) by linear interpolation. Output
 * sample j sits at input position 2j/3; the last fractional position of a
 * frame holds its final sample (the next frame isn't here yet).
 */
export function upsample16kTo24k(pcm: Int16Array): Int16Array {
  const outLen = Math.floor((pcm.length * 3) / 2);
  const out = new Int16Array(outLen);
  const last = pcm.length - 1;
  for (let j = 0; j < outLen; j++) {
    const pos = (j * 2) / 3;
    const i = Math.floor(pos);
    const frac = pos - i;
    const a = pcm[i]!;
    const b = pcm[Math.min(i + 1, last)]!;
    out[j] = Math.round(a + (b - a) * frac);
  }
  return out;
}

class OpenAIRealtimeAdapter implements EngineAdapter {
  readonly label = 'openai-realtime';
  readonly errorCode = 'openai_unavailable';
  private ws?: WsSocket;
  readonly speakers: SpeakerRecognition;
  private startContext = '';
  private tokens: EngineTokens = ZERO_TOKENS;
  private readonly partialByItem = new Map<string, string>();
  /**
   * The user's words in the chat, one message per spoken item, from the first
   * words that are addressed. Not on a speaker-recognising call: who spoke is
   * settled before their words are written, so those are written whole.
   */
  private readonly turnByItem = new Map<string, VoiceTurnWriter>();
  /** The conversation item holding the latest video frame, and a counter for the next one's id. */
  private videoItemId?: string;
  private videoSeq = 0;
  // Per-response bookkeeping, reset on every response.done.
  private responseHadAudio = false;
  private responseHadToolCall = false;
  /** The conversation items the reply being generated, and the one before it, are made of. */
  private replyItemId?: string;
  private lastReplyItemId?: string;
  /** The reply in flight was cut off: what is still streaming of it was never heard. */
  private replyCut = false;
  /** The user is mid-utterance or its transcript has not landed yet. */
  private awaitingUserWords = false;
  /** Reply text that arrived before the user's words were written. */
  private heldReply = '';
  /** From the moment a response.create is sent until its response.done: Realtime allows one. */
  private responseInFlight = false;
  /** Replies asked for while another was going, sent in order as each finishes. */
  private responseQueue: Record<string, unknown>[] = [];
  /** The response.create sent and not yet answered by response.created, to requeue if refused. */
  private unconfirmed?: Record<string, unknown>;

  constructor(
    private readonly host: VoiceCall,
    private readonly deps: OpenAIRealtimeDeps,
  ) {
    this.speakers = new SpeakerRecognition(deps.device, (event, fields, level) =>
      host.log(event, fields, level),
    );
  }

  private instructions(): string {
    const history = this.speakers.historyAllowed();
    return this.host.instructions(history ? this.startContext : '', [
      ...(this.deps.extra ?? []),
      ...this.speakers.instruction(),
    ]);
  }

  /** The tools this speaker may use (`handoff` and history change with who is speaking). */
  private declaredTools(): DeclaredTool[] {
    const history = this.speakers.historyAllowed();
    return this.host.declareTools({
      provider: 'openai',
      handoff: this.speakers.effectiveHandoff(this.deps.handoff ?? 'auto'),
      lookBack: history,
      switchChat: history,
    });
  }

  /** The parts of the session that change with who is speaking. */
  private speakerConfig(): Record<string, unknown> {
    return {
      instructions: this.instructions(),
      tools: this.declaredTools().map(realtimeTool),
      tool_choice: 'auto',
    };
  }

  private updateSession(): void {
    this.sendJson({
      type: 'session.update',
      session: { type: 'realtime', ...this.speakerConfig() },
    });
  }

  private sendJson(msg: unknown): void {
    if (!this.ws || this.host.closed) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch (err) {
      this.host.failure.report(`send to OpenAI Realtime failed: ${(err as Error).message}`);
    }
  }

  async open(): Promise<void> {
    const url = this.deps.wsUrl ?? realtimeUrl(this.deps.model);
    const Ctor = this.deps.wsCtor ?? (WsImpl as unknown as OpenAIWsCtor);
    const key = await requireKey(this.deps.apiKey, 'OpenAI');
    const ws = new Ctor(url, { headers: { Authorization: `Bearer ${key}` } });
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err: Error) => reject(err));
    });
    ws.on('message', (data: Buffer | string) => this.onWsMessage(data));
    ws.on('close', (code: number, reason: Buffer | string) => this.onWsClose(code, reason));
    ws.on('error', (err: Error) => this.host.log('ws error', { err: err.message }, 'warn'));
    const configured = this.host.awaitSetup();
    this.startContext = await this.host.readChat();
    if (this.host.closed) return;
    const instructions = this.instructions();
    // The full text, so what the voice was told can be read back from the log.
    this.host.log('instructions', { instructions });
    this.sendJson({
      type: 'session.update',
      session: realtimeSession({
        instructions,
        tools: this.declaredTools(),
        answerItself: !this.speakers.gate,
        pcm24k: true,
        ...(this.deps.voice !== undefined ? { voice: this.deps.voice } : {}),
        ...(this.deps.transcribeModel !== undefined
          ? { transcribeModel: this.deps.transcribeModel }
          : {}),
        ...(this.deps.soundConfig !== undefined ? { soundConfig: this.deps.soundConfig } : {}),
      }),
    });
    await configured;
    this.speakers.warm();
    this.host.markReady();
  }

  openFailed(err: Error): string {
    return `OpenAI Realtime session failed to open: ${err.message}`;
  }

  // No idle limit is documented for this provider, so the beat is a WebSocket ping:
  // no tokens, no credits, no model input.
  keepaliveBeat(): void {
    try {
      this.ws?.ping();
    } catch (err) {
      this.host.log('keepalive ping failed', { err: (err as Error).message }, 'warn');
    }
  }

  takeMic(pcm: Int16Array): () => void {
    this.speakers.heard(pcm);
    // Converted now: `pcm` may be a view onto a pooled buffer.
    const up = upsample16kTo24k(pcm);
    const audio = Buffer.from(up.buffer, up.byteOffset, up.byteLength).toString('base64');
    return () => this.sendJson({ type: 'input_audio_buffer.append', audio });
  }

  /**
   * One camera or screen frame, added to the conversation as a picture. Only
   * the latest is kept: the one before it is deleted, so the picture the model
   * is billed for each turn is always a single frame (spec/07 § Video on a call).
   */
  onVideoFrame(frame: AudioVideoFrameEvent): void {
    if (!this.host.live) return;
    this.videoSeq += 1;
    const id = `video_frame_${this.videoSeq}`;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        id,
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_image', image_url: `data:${frame.mimeType};base64,${frame.data}` },
        ],
      },
    });
    this.dropVideoFrame();
    this.videoItemId = id;
  }

  /** The camera or share stopped: the last picture goes, so the voice does not think it can still see. */
  onVideoState(on: boolean): void {
    this.host.log(on ? 'video on' : 'video off');
    if (!on) this.dropVideoFrame();
  }

  private dropVideoFrame(): void {
    if (this.videoItemId === undefined) return;
    this.sendJson({ type: 'conversation.item.delete', item_id: this.videoItemId });
    this.videoItemId = undefined;
  }

  speakAbout(text: string): void {
    this.sendJson(userText(text));
    this.askForReply();
  }

  isIdle(): boolean {
    const state = this.host.getState();
    return (
      !this.responseInFlight &&
      this.responseQueue.length === 0 &&
      !this.awaitingUserWords &&
      state !== 'speaking' &&
      state !== 'transcribing'
    );
  }

  // `session.update` replaces the session's tools; the next response uses them.
  reloadTools(): null {
    this.updateSession();
    return null;
  }

  /** The chat's activity is its history: not for someone who may not hear it. */
  acceptsPush(opts: { handoffSettled?: boolean }): boolean {
    if (this.speakers.historyAllowed() || opts.handoffSettled === true) return true;
    this.host.log('a chat reply was not pushed: this speaker may not hear the chat');
    return false;
  }

  // --- what OpenAI sends -------------------------------------------------------------

  private onWsMessage(data: Buffer | string): void {
    let ev: RealtimeServerEvent;
    try {
      ev = JSON.parse(
        typeof data === 'string' ? data : data.toString('utf8'),
      ) as RealtimeServerEvent;
    } catch (err) {
      this.host.failure.report(`unparseable frame from OpenAI Realtime: ${(err as Error).message}`);
      return;
    }
    switch (ev.type) {
      case 'session.updated':
        this.host.setupDone();
        return;
      case 'error':
        this.onError(ev);
        return;
      case 'input_audio_buffer.speech_stopped': {
        const id = ev.item_id ?? '';
        this.speakers.utteranceEnded(
          id,
          ev.audio_end_ms ?? 0,
          () => this.updateSession(),
          () => {
            if (this.speakers.gate && !this.host.closed) this.askForReply();
          },
        );
        return;
      }
      case 'input_audio_buffer.speech_started':
        this.speakers.speechStarted(ev.audio_start_ms ?? 0);
        this.awaitingUserWords = true;
        // The server has already cancelled its reply (interrupt_response).
        if (this.host.replyAudible) this.bargeIn();
        return;
      case 'conversation.item.input_audio_transcription.delta': {
        const id = ev.item_id ?? '';
        const text = (this.partialByItem.get(id) ?? '') + (ev.delta ?? '');
        this.partialByItem.set(id, text);
        if (this.host.getState() === 'listening') this.host.setState('transcribing');
        this.liveWords(id, text);
        this.deps.sendAudio({
          type: 'audio.transcript_partial',
          sessionId: this.host.sessionId,
          text,
        });
        return;
      }
      case 'conversation.item.input_audio_transcription.completed':
        this.onTranscript(ev.item_id ?? '', (ev.transcript ?? '').trim());
        return;
      case 'conversation.item.input_audio_transcription.failed':
        this.partialByItem.delete(ev.item_id ?? '');
        this.settleTurn(ev.item_id ?? '');
        this.host.failure.report(
          `OpenAI Realtime could not transcribe what was said: ${ev.error?.message ?? 'unknown'}`,
        );
        if (this.host.getState() === 'transcribing') this.host.setState('listening');
        this.host.call.flush();
        return;
      case 'response.created':
        this.responseInFlight = true;
        this.unconfirmed = undefined;
        if (this.host.getState() !== 'speaking') this.host.setState('thinking');
        return;
      case 'response.output_audio_transcript.delta':
        if (ev.delta) this.onReplyText(ev.delta);
        return;
      case 'response.output_audio.delta': {
        if (!ev.delta || this.replyCut) return;
        const pcm = pcmFromBase64(ev.delta);
        if (pcm.length === 0) return;
        this.responseHadAudio = true;
        if (ev.item_id !== undefined) this.replyItemId = ev.item_id;
        this.host.playChunk(pcm);
        return;
      }
      case 'response.function_call_arguments.done':
        if (ev.call_id && ev.name) {
          this.responseHadToolCall = true;
          void this.handleToolCall(ev.call_id, ev.name, ev.arguments ?? '{}');
        }
        return;
      case 'response.done':
        this.responseInFlight = false;
        this.unconfirmed = undefined;
        this.onResponseDone(ev.response ?? {});
        this.sendNextResponse();
        this.host.call.flush();
        return;
      default:
        return;
    }
  }

  private onError(ev: RealtimeServerEvent): void {
    // The 60 minute session limit: Realtime says so and closes the socket.
    if (ev.error?.code === 'session_expired' && !this.host.awaitingSetup) {
      this.host.failure.sessionEnded();
      return;
    }
    if (ev.error?.code === 'conversation_already_has_active_response') {
      // Recoverable: a response is going (the server's own turn detection started one).
      // What we asked for goes again when it finishes; the call carries on.
      this.host.log('response.create refused, one is active; requeued', {}, 'warn');
      this.responseInFlight = true;
      if (this.unconfirmed) this.responseQueue.unshift(this.unconfirmed);
      this.unconfirmed = undefined;
      return;
    }
    const message = `OpenAI Realtime error${ev.error?.code ? ` (${ev.error.code})` : ''}: ${ev.error?.message ?? 'unknown'}`;
    const limit = providerLimitFrom('openai', {
      errorCode: ev.error?.code,
      text: ev.error?.message,
    });
    if (this.host.awaitingSetup) {
      this.host.setupFailed(limit ? new ProviderLimitError(limit) : new Error(message));
    } else if (limit) this.host.failure.dieLimit(limit);
    else this.host.failure.report(message);
  }

  /** Ask for the reply to what was just said. One response at a time: with one still going, this one follows it. */
  private askForReply(): void {
    this.requestResponse({ type: 'response.create' });
  }

  /**
   * The only place a response.create is sent. Realtime runs one response at a time, so a
   * request made during one (a tool result, a push, a hand-off answer) waits its turn.
   * Plain "reply to the conversation" requests coalesce: one reply covers every item added.
   */
  private requestResponse(msg: Record<string, unknown>): void {
    if (this.host.closed) return;
    if (this.responseInFlight) {
      const plain = msg['response'] === undefined;
      if (!(plain && this.responseQueue.some((q) => q['response'] === undefined))) {
        this.responseQueue.push(msg);
      }
      return;
    }
    this.responseInFlight = true;
    this.unconfirmed = msg;
    this.sendJson(msg);
  }

  private sendNextResponse(): void {
    const next = this.responseQueue.shift();
    if (next) this.requestResponse(next);
  }

  private onReplyText(delta: string): void {
    // The rest of a reply the user cut off was never said to them.
    if (this.replyCut) return;
    // The voice's words about an agent's answer are written too: what it said of them
    // is a separate thing the user heard and should be able to read.
    if (this.awaitingUserWords) {
      this.heldReply += delta;
      return;
    }
    this.host.replies.spoken().append(delta);
  }

  /** Nothing more of the reply is coming; its message in the chat is complete unless the user cuts it. */
  private finishReply(): void {
    if (!this.host.replies.finish()) return;
    this.lastReplyItemId = this.replyItemId;
    this.replyItemId = undefined;
  }

  /** The user spoke over the reply: cut it, in OpenAI's conversation and in the chat, to what was heard. */
  private bargeIn(): void {
    if (this.responseInFlight) this.replyCut = true;
    const cut = this.host.bargeIn();
    const itemId = cut?.wasCurrent ? this.replyItemId : this.lastReplyItemId;
    this.replyItemId = undefined;
    this.lastReplyItemId = undefined;
    if (cut && itemId !== undefined) {
      this.sendJson({
        type: 'conversation.item.truncate',
        item_id: itemId,
        content_index: 0,
        audio_end_ms: Math.floor(cut.heardMs),
      });
    }
  }

  /** Hands-free: OpenAI hears no mic there, so its own barge-in never fires. Cancel the response it is still making. */
  interruptReply(): void {
    if (!this.host.replyAudible) return;
    if (this.responseInFlight) this.sendJson({ type: 'response.cancel' });
    this.bargeIn();
  }

  /** The user's words are settled (written, or dropped): release any held reply. */
  private releaseHeldReply(): void {
    this.awaitingUserWords = false;
    const held = this.heldReply;
    this.heldReply = '';
    if (held) this.onReplyText(held);
  }

  /** The words so far of a spoken item, into the chat once they are for Patch. */
  private liveWords(itemId: string, text: string): void {
    if (this.speakers.gate) return;
    let turn = this.turnByItem.get(itemId);
    if (turn === undefined) {
      turn = this.deps.timeline.beginTurn(this.host.call.chatId, 'user');
      this.turnByItem.set(itemId, turn);
    }
    turn.set(text);
  }

  /** The words of an item that will not change any more. */
  private settleTurn(itemId: string): void {
    this.turnByItem.get(itemId)?.finish();
    this.turnByItem.delete(itemId);
  }

  private onTranscript(itemId: string, text: string): void {
    // Recognising speakers: who said it is settled before the words are written.
    // The reply waits for the same thing, so nothing reorders.
    const pending = this.speakers.pending(itemId);
    if (pending !== undefined) {
      void pending.then(() => this.onTranscript(itemId, text));
      return;
    }
    this.partialByItem.delete(itemId);
    this.deps.sendAudio({ type: 'audio.transcript_final', sessionId: this.host.sessionId, text });
    if (text.length === 0) {
      this.settleTurn(itemId);
      this.releaseHeldReply();
      if (this.host.getState() === 'transcribing') this.host.setState('listening');
      return;
    }
    this.host.countTurn();
    this.speakers.words(itemId, text);
    const turn =
      this.turnByItem.get(itemId) ?? this.deps.timeline.beginTurn(this.host.call.chatId, 'user');
    this.turnByItem.delete(itemId);
    turn.set(this.speakers.label(text));
    turn.finish();
    // spec/07 § Permission prompts during voice — a spoken yes / no answers a waiting permission.
    this.deps.link.answerPermission(this.host.call.chatId, text);
    this.releaseHeldReply();
    if (this.host.getState() === 'transcribing') this.host.setState('thinking');
  }

  private onResponseDone(response: NonNullable<RealtimeServerEvent['response']>): void {
    const hadAudio = this.responseHadAudio;
    const hadTool =
      this.responseHadToolCall || (response.output ?? []).some((o) => o.type === 'function_call');
    this.responseHadAudio = false;
    this.responseHadToolCall = false;
    const wasCut = this.replyCut;
    this.replyCut = false;
    if (response.usage) {
      this.tokens = addTokens(this.tokens, realtimeUsageTokens(response.usage));
      // What the provider held for this response, so cost growth shows in the log.
      this.host.log('context', { contextTokens: response.usage.input_tokens ?? 0 });
    }
    // Reply text still held for words that never settled is written anyway, rather than lost.
    if (!this.awaitingUserWords) this.finishReply();
    if (response.status === 'failed') {
      const detail =
        response.status_details?.error?.message ?? response.status_details?.reason ?? 'no detail';
      const limit = providerLimitFrom('openai', {
        errorCode: response.status_details?.error?.code,
        text: detail,
      });
      if (limit) this.host.failure.dieLimit(limit);
      else this.host.failure.report(`OpenAI Realtime reply failed: ${detail}`);
    } else if (response.status === 'completed' && !hadAudio && !hadTool) {
      // A reply the user can't hear is a lost reply.
      this.host.failure.report('OpenAI Realtime reply produced no audio for the surface');
    } else if (response.status === 'incomplete') {
      this.host.failure.report(
        `OpenAI Realtime reply cut short: ${response.status_details?.reason ?? 'no detail'}`,
      );
    }
    // A cancelled response was barged in on — tts_end already went out.
    if (hadAudio && response.status !== 'cancelled' && !wasCut) {
      this.deps.sendAudio({ type: 'audio.tts_end', sessionId: this.host.sessionId });
    }
    this.host.setState('listening');
  }

  // --- tools ----------------------------------------------------------------------------

  private async handleToolCall(callId: string, name: string, rawArgs: string): Promise<void> {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      /* the tool reports the missing arguments itself */
    }
    if (
      name === PASS_TO_AGENT_TOOL_NAME ||
      name === SEND_TO_CHAT_TOOL_NAME ||
      name === SWITCH_CHAT_TOOL_NAME
    ) {
      // The chat reads in order: what the user said, what the voice said, then the hand-off.
      this.finishReply();
    }
    let result: string;
    if (name === PASS_TO_AGENT_TOOL_NAME && this.speakers.refusesHandoff()) {
      // Decided here, not by the model: the tool is withdrawn for such a speaker, and a
      // call that arrives anyway (a race with a speaker change) never reaches the agent.
      this.host.log('hand-off refused, speaker not recognised', { args }, 'warn');
      result = prompts.text('voice.speaker.handoff-refused');
    } else {
      const led =
        name === PASS_TO_AGENT_TOOL_NAME
          ? this.speakers.handoffRequest(String(args['request'] ?? ''))
          : null;
      result = (await this.host.callTool(name, led === null ? args : { ...args, request: led }))
        .result;
    }
    if (this.host.closed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ result }) },
    });
    this.askForReply();
  }

  // --- the end ----------------------------------------------------------------------------

  private onWsClose(code: number, reason: Buffer | string): void {
    if (this.host.closed) return;
    const why = typeof reason === 'string' ? reason : reason?.toString('utf8');
    const message = `OpenAI Realtime closed the session (code ${code}${why ? `: ${why}` : ''})`;
    const limit = providerLimitFrom('openai', { wsCode: code, text: why });
    if (this.host.awaitingSetup) {
      this.host.setupFailed(limit ? new ProviderLimitError(limit) : new Error(message));
    } else if (!limit && isRecoverableClose({ wsCode: code, text: why })) {
      this.host.failure.sessionEnded();
    } else this.host.failure.failWith(limit, message);
  }

  async injectTranscript(text: string): Promise<void> {
    if (!this.host.live) return;
    this.sendJson(userText(text));
    this.askForReply();
  }

  /** An out-of-band reply that reads `text` out and is not kept as conversation. */
  async speak(text: string): Promise<void> {
    if (!this.host.live) return;
    this.requestResponse({
      type: 'response.create',
      response: {
        conversation: 'none',
        instructions: `Say exactly the following out loud, verbatim, and nothing else: ${text}`,
      },
    });
  }

  engineCosting(): EngineCosting {
    return { backend: 'openai', model: this.deps.model, tokens: this.tokens, stt: null };
  }

  settle(): void {
    this.releaseHeldReply();
  }

  close(): void {
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
  }
}

/** Text added to the conversation from the user's side: context, or a push to speak about. */
function userText(text: string): Record<string, unknown> {
  return {
    type: 'conversation.item.create',
    item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
  };
}

export function openOpenAIRealtime(
  init: SessionInit,
  deps: OpenAIRealtimeDeps,
): VoiceCall<OpenAIRealtimeAdapter> {
  return new VoiceCall(init, deps, (host) => new OpenAIRealtimeAdapter(host, deps));
}
