// OpenAI Realtime, run by the surface (spec/07 § Direct provider sessions).
//
// The surface opens the provider session itself, over WebRTC, with a client
// secret this host mints from the account's key: the model, voice, instructions
// and tool definitions are fixed in the secret, so the surface cannot change
// what the voice is told. No audio crosses the host. What the host keeps is the
// chat: it answers the voice agent's tools (the surface forwards each call and
// hands the answer back), holds the pushes until nobody is talking and sends them
// down as text for the provider to speak about, writes the transcript the
// surface reports into the chat, and counts the usage it reports for the call's
// cost. Interruption, truncation and echo cancellation are the provider's and
// the browser's own.
//
// NO SILENT FALLBACK. A secret that cannot be minted, or an error the provider
// reports, is the same `openai_unavailable` the relayed session gives.

import type { Logger } from 'pino';
import type {
  AudioDirectErrorEvent,
  AudioDirectToolCallEvent,
  AudioDirectTranscriptEvent,
  AudioDirectUsageEvent,
  AudioEvent,
  AudioSessionMode,
  VoiceHandoff,
} from '@patch/wire/audio';
import { providerLimitMessage, type HostVoiceLimit } from '@patch/wire';
import { limitAudioError, providerLimitFrom } from './providerLimits.js';
import {
  realtimeSession,
  realtimeUsageTokens,
  type RealtimeUsage,
} from './openai-session-config.js';
import { cutText } from './spokenReply.js';
import { addTokens, ZERO_TOKENS, type EngineCosting, type EngineTokens } from './voiceCost.js';
import type { SessionInit, SessionState } from './session.js';
import type { VoiceSessionLike, VoiceTimeline, VoiceTurnWriter } from './voice-session-like.js';
import { voiceAgentInstructions, type VoiceAgentLink } from './voiceAgent.js';
import { VoiceAgentCall, type CallCarry, type DeclaredTool } from './voiceAgentCall.js';
import type { VoiceToolbox } from './voiceTools.js';
import { ChatLookupError } from './chatLookup.js';
import {
  managerHostedInstruction,
  MANAGER_QUICK_TOOLS,
  MANAGER_QUICK_TOOL_NAMES,
  type ManagerVoiceTools,
} from './managerVoice.js';

/** How long the client secret may be used to open the session, in seconds. */
export const CLIENT_SECRET_TTL_SECONDS = 120;

const CLIENT_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets';

export interface OpenAIDirectDeps {
  logger: Logger;
  sendAudio: (ev: AudioEvent) => void;
  /** Where this session's spoken exchanges are written into the chat. */
  timeline: VoiceTimeline;
  /** The voice agent's tools the host answers, and the chat's start context. */
  link: VoiceAgentLink;
  /** The account's voice instructions (spec/07 § Voice instructions). */
  instructions: string;
  /** How the voice sounds, as the user wrote it; goes in the instructions after them. */
  tone?: string;
  /** How it sounds, as `session` fields (`soundConfig` of the OpenAI engine description). */
  soundConfig?: Record<string, unknown>;
  /** The account's OpenAI Realtime key. It never leaves the host. */
  apiKey: string;
  model: string;
  voice?: string;
  transcribeModel?: string;
  handoff?: VoiceHandoff;
  toolbox: VoiceToolbox;
  /** Set only on a call to the Manager (spec/07 § A call to the Manager). */
  manager?: ManagerVoiceTools;
  /** What follows the voice instructions: the owner's prompt on an app. */
  extra?: string[];
  /** The call could not go on: the audio server ends the surface's session. */
  onFatal?: (message: string) => void;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  /** Test seam: override the client secrets URL. */
  secretsUrl?: string;
  now?: () => number;
}

/** The frames a surface running its own provider session sends the host. */
export type DirectSurfaceFrame =
  | AudioDirectToolCallEvent
  | AudioDirectTranscriptEvent
  | AudioDirectUsageEvent
  | AudioDirectErrorEvent
  | { type: 'audio.state'; sessionId: string; state: SessionState };

/** A session whose provider side is run by the surface: the audio server routes its frames here. */
export interface DirectSession {
  onDirectFrame(frame: DirectSurfaceFrame): void;
}

export function isDirectSession(s: VoiceSessionLike): s is VoiceSessionLike & DirectSession {
  return 'onDirectFrame' in s;
}

export class OpenAIDirectSession implements VoiceSessionLike, DirectSession {
  private readonly init: SessionInit;
  private readonly deps: OpenAIDirectDeps;
  private readonly call: VoiceAgentCall;
  private state: SessionState = 'connecting';
  private mode: AudioSessionMode;
  private closed = false;
  private fatal = false;
  private attached = false;
  private tokens: EngineTokens = ZERO_TOKENS;
  private turns = 0;
  /** The user's words in the chat, one message per spoken item. */
  private readonly userTurns = new Map<string, VoiceTurnWriter>();
  /** The voice's words in the chat, one message per reply. */
  private readonly replyTurns = new Map<string, VoiceTurnWriter>();
  /**
   * The user is speaking or their words have not landed: the voice's words wait,
   * so the chat reads in order (what was said, then what was answered).
   */
  private userPending = false;
  private heldReplies = new Map<string, AudioDirectTranscriptEvent>();

  constructor(init: SessionInit, deps: OpenAIDirectDeps, carry?: CallCarry) {
    this.init = init;
    this.deps = deps;
    this.mode = init.mode ?? 'call';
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
      ...(carry ? { carry } : {}),
      sendAudio: deps.sendAudio,
      ...(init.callReason !== undefined ? { callReason: init.callReason } : {}),
    });
  }

  getMode(): AudioSessionMode {
    return this.mode;
  }

  /** The surface applies the mode to the provider session itself; the host only keeps it. */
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

  stats(): { micFrames: number; micSeconds: number; vadEvents: number; turns: number } {
    return { micFrames: 0, micSeconds: 0, vadEvents: 0, turns: this.turns };
  }

  engineCosting(): EngineCosting {
    return { backend: 'openai', model: this.deps.model, tokens: this.tokens, stt: null };
  }

  setLine(up: boolean): void {
    this.call.setLine(up);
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

  private reportError(message: string): void {
    this.deps.logger.error({ sessionId: this.init.sessionId, message }, 'openai-direct: error');
    this.deps.sendAudio({
      type: 'audio.error',
      code: 'openai_unavailable',
      message,
      sessionId: this.init.sessionId,
    });
  }

  private die(message: string): void {
    if (this.fatal || this.closed) return;
    this.fatal = true;
    this.reportError(message);
    this.deps.onFatal?.(message);
  }

  /** The account is out of credits: say so, in the provider's name, and end the call. */
  private dieLimit(limit: HostVoiceLimit): void {
    if (this.fatal || this.closed) return;
    this.fatal = true;
    this.deps.logger.error(
      { sessionId: this.init.sessionId, limit },
      'openai-direct: out of credits',
    );
    this.deps.sendAudio(limitAudioError(limit, this.init.sessionId));
    this.deps.onFatal?.(providerLimitMessage(limit));
  }

  /** What the provider refused or failed with: the limit it means, or the failure as it is. */
  private fail(code: string | undefined, message: string): void {
    const limit = providerLimitFrom('openai', { errorCode: code, text: message });
    if (limit) this.dieLimit(limit);
    else this.die(message);
  }

  private instructions(startContext: string): string {
    return voiceAgentInstructions({
      instructions: this.deps.manager
        ? managerHostedInstruction(
            this.deps.manager.voicePrompt?.(),
            this.deps.manager.managerPrompt?.(),
          )
        : this.deps.instructions,
      extra: [...(this.deps.extra ?? [])],
      ...(this.deps.tone !== undefined ? { tone: this.deps.tone } : {}),
      startContext,
    });
  }

  onSessionStart(): void {
    if (this.state !== 'connecting') return;
    void this.mint().catch((err: Error) => this.fail(undefined, err.message));
  }

  /** Mint the client secret with everything the voice is told fixed in it, and hand it to the surface. */
  private async mint(): Promise<void> {
    // The chat as it stands, at the end of the instructions. A chat that cannot be read fails loudly.
    const startContext = await this.call.startContext();
    await this.call.loadTools();
    if (this.closed) return;
    const manager = this.deps.manager !== undefined;
    const tools: DeclaredTool[] = this.call.tools({
      provider: 'openai',
      // A Manager call is an ordinary call with the Manager's extra tools on top.
      handoff: this.deps.handoff ?? 'auto',
      lookBack: true,
      switchChat: true,
      ...(manager ? { quick: MANAGER_QUICK_TOOLS } : {}),
    });
    const instructions = this.instructions(startContext);
    // The full text, so what the voice was told can be read back from the log.
    this.deps.logger.info(
      { sessionId: this.init.sessionId, instructions },
      'openai-direct: instructions',
    );
    const session = realtimeSession({
      instructions,
      tools,
      ...(this.deps.voice !== undefined ? { voice: this.deps.voice } : {}),
      ...(this.deps.transcribeModel !== undefined
        ? { transcribeModel: this.deps.transcribeModel }
        : {}),
      ...(this.deps.soundConfig !== undefined ? { soundConfig: this.deps.soundConfig } : {}),
    });
    const now = this.deps.now ?? Date.now;
    const res = await (this.deps.fetchImpl ?? fetch)(this.deps.secretsUrl ?? CLIENT_SECRETS_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.deps.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: CLIENT_SECRET_TTL_SECONDS },
        session: { ...session, model: this.deps.model },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      value?: string;
      expires_at?: number;
      error?: { message?: string; code?: string };
    };
    if (this.closed) return;
    if (!res.ok || typeof body.value !== 'string') {
      this.fail(
        body.error?.code,
        `OpenAI could not start a Realtime session (${res.status}): ${body.error?.message ?? 'no detail'}`,
      );
      return;
    }
    this.deps.sendAudio({
      type: 'audio.direct_session',
      sessionId: this.init.sessionId,
      provider: 'openai',
      model: this.deps.model,
      clientSecret: body.value,
      expiresAt:
        typeof body.expires_at === 'number'
          ? body.expires_at * 1000
          : now() + CLIENT_SECRET_TTL_SECONDS * 1000,
    });
  }

  onDirectFrame(frame: DirectSurfaceFrame): void {
    if (this.closed || this.fatal) return;
    switch (frame.type) {
      case 'audio.state':
        this.onState(frame.state);
        return;
      case 'audio.direct_tool_call':
        void this.onToolCall(frame);
        return;
      case 'audio.direct_transcript':
        this.onTranscript(frame);
        return;
      case 'audio.direct_usage':
        this.tokens = addTokens(this.tokens, realtimeUsageTokens(frame.usage as RealtimeUsage));
        return;
      case 'audio.direct_error':
        this.fail(frame.code, frame.message);
        return;
    }
  }

  /** The surface says where the conversation stands: the session is set up, or someone is talking. */
  private onState(next: SessionState): void {
    this.state = next;
    if (next === 'transcribing') this.userPending = true;
    if (next !== 'connecting' && !this.attached) {
      this.attached = true;
      this.call.attach({
        speakAbout: (text) =>
          this.deps.sendAudio({
            type: 'audio.direct_say',
            sessionId: this.init.sessionId,
            text,
            verbatim: false,
          }),
        isIdle: () => this.state === 'listening',
        // The provider's own audio buffer reports when the voice stops speaking.
        playbackLeftMs: () => 0,
        unspoken: () => '',
        reloadTools: () =>
          'the voice keeps the tools it started the call with; the next call has the new ones',
      });
      return;
    }
    this.call.flush();
  }

  /** The voice agent's own tools, answered here; the answer goes back to the surface for the provider. */
  private async onToolCall(frame: AudioDirectToolCallEvent): Promise<void> {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(frame.arguments) as Record<string, unknown>;
    } catch {
      /* the tool reports the missing arguments itself */
    }
    const manager = this.deps.manager;
    const output =
      manager && MANAGER_QUICK_TOOL_NAMES.has(frame.name)
        ? await this.managerTool(manager, frame.name, args)
        : await this.call.runTool(frame.name, args);
    if (this.closed || this.fatal) return;
    this.deps.sendAudio({
      type: 'audio.direct_tool_result',
      sessionId: this.init.sessionId,
      callId: frame.callId,
      output: JSON.stringify({ result: output }),
    });
  }

  /** A Manager call's own quick tools (spec/07 § A call to the Manager), answered at once. */
  private async managerTool(
    manager: ManagerVoiceTools,
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    this.deps.logger.info(
      { sessionId: this.init.sessionId, tool: name, args },
      'openai-direct: manager tool',
    );
    try {
      return await manager.quick(
        name,
        args,
        this.init.deviceId !== undefined ? { deviceId: this.init.deviceId } : {},
      );
    } catch (err) {
      const reason = (err as Error).message;
      if (!(err instanceof ChatLookupError)) this.reportError(`${name} failed: ${reason}`);
      return reason;
    }
  }

  private onTranscript(frame: AudioDirectTranscriptEvent): void {
    if (frame.role === 'user') this.onUserWords(frame);
    else this.onReplyWords(frame);
  }

  private onUserWords(frame: AudioDirectTranscriptEvent): void {
    let turn = this.userTurns.get(frame.itemId);
    if (turn === undefined && frame.text !== '') {
      turn = this.deps.timeline.beginTurn(this.call.chatId, 'user');
      this.userTurns.set(frame.itemId, turn);
    }
    turn?.set(frame.text);
    if (!frame.final) return;
    turn?.finish();
    this.userTurns.delete(frame.itemId);
    if (frame.text !== '') {
      this.turns += 1;
      // spec/07 § Permission prompts during voice — a spoken yes / no answers a waiting permission.
      this.deps.link.answerPermission(this.call.chatId, frame.text);
    }
    this.userPending = false;
    for (const held of this.heldReplies.values()) this.onReplyWords(held);
    this.heldReplies.clear();
  }

  private onReplyWords(frame: AudioDirectTranscriptEvent): void {
    if (this.userPending) {
      this.heldReplies.set(frame.itemId, frame);
      return;
    }
    let turn = this.replyTurns.get(frame.itemId);
    if (turn === undefined) {
      if (frame.text === '') return;
      turn = this.deps.timeline.beginTurn(this.call.chatId, 'assistant');
      this.replyTurns.set(frame.itemId, turn);
    }
    turn.set(frame.cut === true ? cutText(frame.text) : frame.text);
    if (frame.final || frame.cut === true) {
      turn.finish();
      this.replyTurns.delete(frame.itemId);
    }
  }

  async onMicFrame(): Promise<void> {
    throw new Error('this call runs between the surface and OpenAI; the host takes no audio');
  }

  /** Not a note engine — this class only backs `role: 'voice-call'`. */
  async finalizeNote(): Promise<boolean> {
    return false;
  }

  async injectTranscript(text: string): Promise<void> {
    this.say(text, false);
  }

  interruptReply(): void {
    throw new Error('a direct call is not behind the hands-free gate');
  }

  /** An out-of-band reply that reads `text` out and is not kept as conversation. */
  async speak(text: string): Promise<void> {
    this.say(text, true);
  }

  private say(text: string, verbatim: boolean): void {
    if (this.closed || !this.attached) return;
    this.deps.sendAudio({
      type: 'audio.direct_say',
      sessionId: this.init.sessionId,
      text,
      verbatim,
    });
  }

  /** What the next session needs to carry this call on. */
  carry(): CallCarry {
    return this.call.carry();
  }

  async close(reason: string): Promise<void> {
    if (this.closed) return;
    this.deps.logger.info({ sessionId: this.init.sessionId, reason }, 'openai-direct: closing');
    this.userPending = false;
    for (const held of this.heldReplies.values()) this.onReplyWords(held);
    this.heldReplies.clear();
    for (const turn of [...this.userTurns.values(), ...this.replyTurns.values()]) turn.finish();
    this.call.close(reason);
    this.closed = true;
  }
}
