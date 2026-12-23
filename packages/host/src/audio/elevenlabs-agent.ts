// ElevenLabs Agents as a voice agent engine (spec/07 § Voice, the `elevenlabs`
// backend). The host relays the surface's mic PCM to one ElevenLabs Agents
// conversation over a server-side WebSocket and streams the agent's audio back
// down the surface's audio socket, so no surface holds a key. Everything about
// the call itself is the shared VoiceCall; this file is the Agents protocol.
//
// An ElevenLabs agent is a stored object (prompt, LLM, tools, voice), and its
// tools cannot be overridden per conversation. So Patch keeps ONE permanent agent
// per kind of call (elevenlabs-registry.ts), created on the first call and updated
// in place when the voice agent setup changes. Each call opens a conversation on
// it and overrides only the prompt, which carries the chat's start context.
// Nothing is deleted afterwards, so ElevenLabs keeps every conversation and its
// charge breakdown.
//
// Audio: the agent is created with 16 kHz PCM in (what surfaces send) and 24 kHz
// PCM out (what the surfaces play). The formats the conversation reports back are
// checked; a mismatch fails the session rather than playing garbled audio.
//
// In hands-free the audio server's gate holds the mic and hands this session
// only the words of an addressed utterance (`injectTranscript`).
//
// Barge-in: ElevenLabs keeps the agent's record of its reply on its side and cuts
// it there when the user interrupts, then reports what was heard
// (`agent_response_correction`). The chat's message waits for that and is cut to it.

import { requireKey, type KeySource } from './keySource.js';
import { ProviderLimitError, providerLimitFrom } from './providerLimits.js';
import { isRecoverableClose } from './providerClose.js';
import { WebSocket as WsImpl, type WebSocket as WsSocket } from 'ws';
import { mergeConfig } from '@patch/wire/audio';
import type { SpokenReply } from './spokenReply.js';
import { ZERO_TOKENS, type EngineCosting } from './voiceCost.js';
import type { SessionInit } from './session.js';
import { isNoiseTranscript } from './voiceAgent.js';
import type { CallCarry, DeclaredTool } from './voiceAgentCall.js';
import type { ElevenLabsAgentRegistry, ElevenLabsFetch } from './elevenlabs-registry.js';
import type { CallDeps, EngineAdapter } from './engineAdapter.js';
import { pcmFromBase64, VoiceCall } from './voiceCall.js';

export { ELEVENLABS_API_BASE, type ElevenLabsFetch } from './elevenlabs-registry.js';
const INPUT_FORMAT = 'pcm_16000';
const OUTPUT_FORMAT = 'pcm_24000';

/**
 * Longest a call may run. Set explicitly: left unset, ElevenLabs applies its own
 * default cap (about 10 minutes) and cuts longer calls off. One hour bounds the
 * spend at the $0.08/min billing rate (about $4.80) if a call is left open.
 */
export const ELEVENLABS_MAX_CALL_SECONDS = 3600;

/**
 * The server events the call is sent. Naming them replaces ElevenLabs' default
 * set, so this is every event the session handles. `agent_response_complete` is
 * the end of a reply and is only sent when asked for here; it is the only event
 * that marks the end of a reply's audio (`agent_response` arrives once the text is
 * done, usually while its audio is still streaming).
 */
export const CLIENT_EVENTS = [
  'conversation_initiation_metadata',
  'ping',
  'audio',
  'interruption',
  'user_transcript',
  'agent_response',
  'agent_response_correction',
  'agent_response_complete',
  'client_tool_call',
  'vad_score',
] as const;

/**
 * ElevenLabs' voice-activity score at or above which the user is speaking. Patch reports
 * `transcribing` from then, as every engine does when the user starts to speak, and `listening`
 * again once the score has stayed below it for {@link VAD_QUIET_MS} with no words to show for it.
 */
const VAD_SPEECH = 0.5;
const VAD_QUIET_MS = 1500;

/**
 * How long the agent has to be provisioned, connected and initiated before the
 * call is declared failed. Kept under the phone's 15s connect timeout so the
 * user is told which stage stalled instead of "no answer from the host".
 */
export const SETUP_TIMEOUT_MS = 12_000;

/** Expressive audio tags the voice model writes into its text (`[happy] Banana!`). */
const AUDIO_TAG = /\[[a-z][a-z ]*\]\s*/gi;

export type ElevenLabsWsCtor = new (url: string) => WsSocket;

export interface ElevenLabsAgentDeps extends CallDeps {
  sendBinary: (pcm: Int16Array) => void;
  onSessionEnded: (carry: CallCarry) => void;
  /** How it sounds, as `conversation_config` fields (`soundConfig` of the ElevenLabs engine description). */
  soundConfig?: Record<string, unknown>;
  /** The permanent agents this host's calls run on. */
  agents: ElevenLabsAgentRegistry;
  /** ELEVEN_LABS_API_KEY. The caller refuses to construct this without one. */
  apiKey: KeySource;
  /** The agent's LLM, from the voice agent setup. */
  llm: string;
  /** An ElevenLabs voice id; absent uses the platform default voice. */
  voice?: string;
  /** Override of {@link SETUP_TIMEOUT_MS}. */
  setupTimeoutMs?: number;
  /** Test seams. */
  wsCtor?: ElevenLabsWsCtor;
  fetchImpl?: ElevenLabsFetch;
  apiBase?: string;
}

interface AgentEvent {
  type?: string;
  conversation_initiation_metadata_event?: {
    conversation_id?: string;
    agent_output_audio_format?: string;
    user_input_audio_format?: string;
  };
  user_transcription_event?: { user_transcript?: string };
  agent_response_event?: { agent_response?: string };
  audio_event?: { audio_base_64?: string; event_id?: number };
  interruption_event?: { event_id?: number };
  agent_response_correction_event?: {
    original_agent_response?: string;
    corrected_agent_response?: string;
  };
  ping_event?: { event_id?: number; ping_ms?: number };
  client_tool_call?: { tool_name?: string; tool_call_id?: string; parameters?: unknown };
  vad_score_event?: { vad_score?: number };
  // Tolerated spellings of a provider-side error.
  message?: string;
  error?: string | { message?: string };
}

class ElevenLabsAgentAdapter implements EngineAdapter {
  readonly label = 'elevenlabs-agent';
  readonly errorCode = 'elevenlabs_unavailable';
  private ws?: WsSocket;
  private setupStage = 'reading the chat';
  /** When ElevenLabs' VAD last fell quiet while the user was speaking. */
  private vadQuietSince?: number;
  private openedAt?: number;
  private conversationId?: string;
  private closedAt?: number;
  /** The agent's reply to a noise-only transcript is dropped. */
  private suppressReply = false;
  private audioOpen = false;
  /** A reply the user cut off, waiting for ElevenLabs to say what was heard of it. */
  private interrupted?: SpokenReply;

  constructor(
    private readonly host: VoiceCall,
    private readonly deps: ElevenLabsAgentDeps,
  ) {}

  engineCosting(): EngineCosting {
    const end = this.closedAt ?? this.host.now();
    return {
      backend: 'elevenlabs',
      model: this.deps.llm,
      tokens: ZERO_TOKENS,
      stt: null,
      agentSeconds: this.openedAt === undefined ? 0 : Math.max(0, (end - this.openedAt) / 1000),
      ...(this.conversationId !== undefined ? { conversationIds: [this.conversationId] } : {}),
    };
  }

  // --- the permanent agent ---------------------------------------------------

  private clientTool(t: DeclaredTool) {
    return {
      tool_config: {
        type: 'client',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        // The agent waits for the host's answer — a dispatch can take minutes.
        expects_response: true,
        response_timeout_secs: -1,
      },
    };
  }

  private async provision(startContext: string): Promise<{ url: string; prompt: string }> {
    const tools = this.host.declareTools({ provider: 'elevenlabs' }).map((t) => this.clientTool(t));
    // This call's prompt, in full, so what the voice was told can be read back from the log.
    const prompt = this.host.instructions(startContext);
    this.host.log('prompt', { prompt });
    const api = {
      apiKey: await requireKey(this.deps.apiKey, 'ElevenLabs'),
      ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
      ...(this.deps.apiBase ? { apiBase: this.deps.apiBase } : {}),
    };
    // The stored prompt is the setup's own (instructions and tone); the chat and the call's
    // extras are per call and go in as an override.
    const storedPrompt = this.host.instructions('', []);
    const manager = this.deps.manager !== undefined;
    const agentId = await this.deps.agents.ensure(api, {
      key: manager ? 'manager' : 'voice',
      name: manager ? 'patch-voice-manager' : 'patch-voice',
      settings: {
        clientEvents: CLIENT_EVENTS,
        llm: this.deps.llm,
        voice: this.deps.voice ?? null,
        sound: this.deps.soundConfig ?? null,
        prompt: storedPrompt,
      },
      tools,
      conversationConfig: (toolIds) =>
        mergeConfig(
          {
            agent: {
              // Empty: the agent waits for the user to speak first. An agent's call opens
              // with its reason as the call's first push (VoiceAgentCall), as on every provider.
              first_message: '',
              prompt: { prompt: storedPrompt, llm: this.deps.llm, tool_ids: toolIds },
            },
            conversation: {
              max_duration_seconds: ELEVENLABS_MAX_CALL_SECONDS,
              client_events: [...CLIENT_EVENTS],
            },
            asr: { user_input_audio_format: INPUT_FORMAT },
            tts: {
              agent_output_audio_format: OUTPUT_FORMAT,
              ...(this.deps.voice ? { voice_id: this.deps.voice } : {}),
            },
          },
          this.deps.soundConfig ?? {},
        ),
    });
    return { url: await this.deps.agents.signedUrl(api, agentId), prompt };
  }

  // --- session lifecycle -----------------------------------------------------

  async open(): Promise<void> {
    const limit = this.deps.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
    const timer = setTimeout(() => {
      this.host.failure.die(
        `ElevenLabs agent did not start within ${Math.round(limit / 1000)}s (stalled ${this.setupStage})`,
      );
    }, limit);
    try {
      await this.connect();
    } finally {
      clearTimeout(timer);
    }
  }

  openFailed(err: Error): string {
    return `ElevenLabs Agents session failed to open: ${err.message}`;
  }

  private async connect(): Promise<void> {
    const startContext = await this.host.readChat();
    this.setupStage = 'finding the agent';
    const { url, prompt } = await this.provision(startContext);
    if (this.host.closed) return;
    this.setupStage = 'opening the conversation socket';
    const Ctor = this.deps.wsCtor ?? (WsImpl as unknown as ElevenLabsWsCtor);
    const ws = new Ctor(url);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err: Error) => reject(err));
    });
    this.openedAt = this.host.now();
    ws.on('message', (data: Buffer | string) => this.onWsMessage(data));
    ws.on('close', (code: number, reason: Buffer | string) => this.onWsClose(code, reason));
    ws.on('error', (err: Error) => this.host.log('ws error', { err: err.message }, 'warn'));
    const configured = this.host.awaitSetup();
    this.setupStage = 'waiting for the agent to initiate';
    this.sendJson({
      type: 'conversation_initiation_client_data',
      conversation_config_override: { agent: { prompt: { prompt } } },
    });
    await configured;
    this.host.markReady();
  }

  private sendJson(msg: unknown): void {
    if (!this.ws || this.host.closed) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch (err) {
      this.host.failure.report(`send to ElevenLabs Agents failed: ${(err as Error).message}`);
    }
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
    // Copied now: `pcm` may be a view onto a pooled buffer.
    const chunk = Buffer.from(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    return () => this.sendJson({ user_audio_chunk: chunk.toString('base64') });
  }

  // `user_message` is a turn the agent answers; `contextual_update` would inform it silently.
  speakAbout(text: string): void {
    this.sendJson({ type: 'user_message', text });
  }

  isIdle(): boolean {
    return !this.audioOpen && this.host.getState() === 'listening';
  }

  // The agent and its tools are created for the call before it connects; the conversation
  // socket has no message to change them.
  reloadTools(): string {
    return 'ElevenLabs cannot change tools during a call; the next call has them';
  }

  // --- provider events -------------------------------------------------------

  private onWsMessage(data: Buffer | string): void {
    let ev: AgentEvent;
    try {
      ev = JSON.parse(typeof data === 'string' ? data : data.toString('utf8')) as AgentEvent;
    } catch (err) {
      this.host.failure.report(
        `unparseable frame from ElevenLabs Agents: ${(err as Error).message}`,
      );
      return;
    }
    switch (ev.type) {
      case 'conversation_initiation_metadata': {
        const m = ev.conversation_initiation_metadata_event ?? {};
        if (m.conversation_id) this.conversationId = m.conversation_id;
        if (
          m.agent_output_audio_format !== OUTPUT_FORMAT ||
          m.user_input_audio_format !== INPUT_FORMAT
        ) {
          this.host.setupFailed(
            new Error(
              `ElevenLabs conversation audio is ${m.user_input_audio_format ?? '?'} in / ` +
                `${m.agent_output_audio_format ?? '?'} out, expected ${INPUT_FORMAT} / ${OUTPUT_FORMAT}`,
            ),
          );
          return;
        }
        this.host.setupDone();
        return;
      }
      case 'ping':
        this.sendJson({ type: 'pong', event_id: ev.ping_event?.event_id });
        return;
      case 'user_transcript':
        this.onTranscript((ev.user_transcription_event?.user_transcript ?? '').trim());
        return;
      case 'agent_response':
        this.onAgentResponse(ev.agent_response_event?.agent_response ?? '');
        return;
      case 'audio':
        this.onAudio(ev.audio_event?.audio_base_64);
        return;
      case 'agent_response_complete':
        this.endAudio(false);
        return;
      case 'interruption':
        this.onInterruption();
        return;
      case 'vad_score':
        this.onVadScore(ev.vad_score_event?.vad_score ?? 0);
        return;
      case 'agent_response_correction':
        // ElevenLabs' own record of what was heard of the interrupted reply: the
        // chat's message becomes exactly that.
        this.settleInterrupted(ev.agent_response_correction_event?.corrected_agent_response);
        return;
      case 'client_tool_call': {
        const call = ev.client_tool_call ?? {};
        if (call.tool_call_id)
          void this.handleToolCall(call.tool_call_id, call.tool_name ?? '', call.parameters);
        return;
      }
      case 'error': {
        const detail =
          typeof ev.error === 'string' ? ev.error : (ev.error?.message ?? ev.message ?? 'unknown');
        const message = `ElevenLabs Agents error: ${detail}`;
        const limit = providerLimitFrom('elevenlabs', { text: detail });
        if (this.host.awaitingSetup) {
          this.host.setupFailed(limit ? new ProviderLimitError(limit) : new Error(message));
        } else if (limit) this.host.failure.dieLimit(limit);
        else this.host.failure.report(message);
        return;
      }
      default:
        return;
    }
  }

  private onTranscript(text: string): void {
    // A new turn begins: whatever the last one suppressed is over.
    this.suppressReply = false;
    this.vadQuietSince = undefined;
    this.endAudio(false);
    if (isNoiseTranscript(text)) {
      // ElevenLabs transcribes noise as "..." — not a turn, not a bubble, and the voice's
      // answer to it is dropped.
      this.suppressReply = true;
      this.host.setState('listening');
      this.host.call.flush();
      return;
    }
    this.deps.sendAudio({ type: 'audio.transcript_final', sessionId: this.host.sessionId, text });
    this.host.countTurn();
    // ElevenLabs gives the user's words once, whole: that is when they reach the chat.
    const turn = this.deps.timeline.beginTurn(this.host.call.chatId, 'user');
    turn.set(text);
    turn.finish();
    // spec/07 § Permission prompts during voice — a spoken yes / no answers a waiting permission.
    this.deps.link.answerPermission(this.host.call.chatId, text);
    this.host.setState('thinking');
  }

  private onAgentResponse(raw: string): void {
    const text = raw.replace(AUDIO_TAG, '');
    if (this.suppressReply || isNoiseTranscript(text)) return;
    // What the voice said is written into the chat, apart from the agent's own messages,
    // from its first word. The provider's own spacing and paragraph breaks are kept;
    // a space goes between chunks only where neither side has any.
    const reply = this.spokenReply();
    const joined = reply.hasText() && !/\s$/.test(reply.text()) && !/^\s/.test(text);
    reply.append(joined ? ` ${text}` : text);
  }

  /** The reply being spoken now, begun on its first words or audio. */
  private spokenReply(): SpokenReply {
    this.settleInterrupted(undefined);
    return this.host.replies.spoken();
  }

  private onAudio(audio: string | undefined): void {
    if (this.suppressReply || !audio) return;
    const pcm = pcmFromBase64(audio);
    if (pcm.length === 0) return;
    this.spokenReply();
    this.audioOpen = true;
    this.host.playChunk(pcm);
  }

  /**
   * The reply is over for ElevenLabs (or, `bargedIn`, cut off): close the
   * surface's playback of it, and finish its message in the chat — whole, or
   * as far as the user heard.
   */
  private endAudio(bargedIn: boolean): void {
    if (bargedIn) {
      // What was heard is ElevenLabs' to say (`agent_response_correction`): the
      // message waits for it rather than guessing from the audio.
      this.interrupted = this.host.replies.stop() ?? this.interrupted;
    } else this.host.replies.finish();
    if (!this.audioOpen) return;
    this.audioOpen = false;
    this.deps.sendAudio({
      type: 'audio.tts_end',
      sessionId: this.host.sessionId,
      ...(bargedIn ? { bargedIn: true } : {}),
    });
    if (!bargedIn) this.host.setState('listening');
    this.host.call.flush();
  }

  /**
   * ElevenLabs' account of what was heard of the interrupted reply arrived:
   * the chat's message is cut to it. With none, the message is cut where it
   * stands, and that is said.
   */
  private settleInterrupted(corrected: string | undefined): void {
    const target = this.interrupted;
    if (!target) return;
    this.interrupted = undefined;
    if (corrected === undefined) {
      this.host.log(
        'no correction came for the interrupted reply; its text stands, marked as cut',
        {},
        'warn',
      );
      target.cutAs(target.text());
      return;
    }
    target.cutAs(corrected.replace(AUDIO_TAG, ''));
  }

  /** The user starting to speak, and stopping without words, as ElevenLabs' VAD hears it. */
  private onVadScore(score: number): void {
    if (score >= VAD_SPEECH) {
      this.vadQuietSince = undefined;
      if (this.host.getState() === 'listening') this.host.setState('transcribing');
      return;
    }
    if (this.host.getState() !== 'transcribing') return;
    const now = this.host.now();
    this.vadQuietSince ??= now;
    if (now - this.vadQuietSince >= VAD_QUIET_MS) {
      this.vadQuietSince = undefined;
      this.host.setState('listening');
    }
  }

  private sendBargeIn(): void {
    this.deps.sendAudio({
      type: 'audio.barge_in',
      sessionId: this.host.sessionId,
      at: this.host.now(),
    });
  }

  /**
   * Hands-free: the shared gate heard the user speak over the reply. The Agents socket
   * has no message that cancels a reply in progress, so playback is cut as an interruption
   * cuts it and what the agent still says of that reply is dropped until the next turn.
   */
  interruptReply(): void {
    if (!this.host.replyAudible) return;
    this.sendBargeIn();
    this.endAudio(true);
    this.suppressReply = true;
    this.host.setState('listening');
  }

  private onInterruption(): void {
    // Barge-in: the agent has stopped; stop what the surface is still playing.
    this.suppressReply = false;
    if (this.host.replyAudible) this.sendBargeIn();
    this.endAudio(true);
    // The user is speaking over it.
    this.host.setState('transcribing');
  }

  // --- tools -------------------------------------------------------------------

  private async handleToolCall(callId: string, name: string, params: unknown): Promise<void> {
    const args =
      typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
    const { result, isError } = await this.host.callTool(name, args);
    if (this.host.closed || this.host.failure.fatal) return;
    this.sendJson({
      type: 'client_tool_result',
      tool_call_id: callId,
      result,
      is_error: isError,
    });
  }

  // --- the rest -----------------------------------------------------------------

  async injectTranscript(text: string): Promise<void> {
    if (!this.host.live) return;
    this.suppressReply = false;
    this.sendJson({ type: 'user_message', text });
  }

  /** ElevenLabs Agents have no say-this-verbatim message; refuse loudly rather than paraphrase. */
  async speak(): Promise<void> {
    this.host.failure.report('speak() is not supported on the ElevenLabs Agents backend');
  }

  private onWsClose(code: number, reason: Buffer | string): void {
    if (this.host.closed) return;
    const why = typeof reason === 'string' ? reason : reason?.toString('utf8');
    const hitLimit = code === 1000 && /max call duration/i.test(why ?? '');
    if (hitLimit && !this.host.awaitingSetup) {
      this.host.log('call limit reached');
      this.host.failure.sessionEnded();
      return;
    }
    const message = `ElevenLabs Agents closed the session (code ${code}${why ? `: ${why}` : ''})`;
    const limit = providerLimitFrom('elevenlabs', { wsCode: code, text: why });
    if (this.host.awaitingSetup) {
      this.host.setupFailed(limit ? new ProviderLimitError(limit) : new Error(message));
    } else if (!limit && isRecoverableClose({ wsCode: code, text: why })) {
      this.host.failure.sessionEnded();
    } else this.host.failure.failWith(limit, message);
  }

  settle(): void {
    this.settleInterrupted(undefined);
  }

  close(): void {
    this.closedAt = this.host.now();
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
  }
}

export function openElevenLabsAgent(
  init: SessionInit,
  deps: ElevenLabsAgentDeps,
): VoiceCall<ElevenLabsAgentAdapter> {
  return new VoiceCall(init, deps, (host) => new ElevenLabsAgentAdapter(host, deps));
}
