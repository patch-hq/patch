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

import { requireKey, type KeySource } from './keySource.js';
import type {
  AudioDirectErrorEvent,
  AudioDirectToolCallEvent,
  AudioDirectTranscriptEvent,
  AudioDirectUsageEvent,
} from '@patch/wire/audio';
import { ProviderLimitError, providerLimitFrom } from './providerLimits.js';
import {
  realtimeSession,
  realtimeUsageTokens,
  type RealtimeUsage,
} from './openai-session-config.js';
import { cutText } from './spokenReply.js';
import { addTokens, ZERO_TOKENS, type EngineCosting, type EngineTokens } from './voiceCost.js';
import type { SessionInit, SessionState } from './session.js';
import type { VoiceSessionLike, VoiceTurnWriter } from './voice-session-like.js';
import type { CallDeps, EngineAdapter } from './engineAdapter.js';
import { VoiceCall } from './voiceCall.js';

/** How long the client secret may be used to open the session, in seconds. */
export const CLIENT_SECRET_TTL_SECONDS = 120;

const CLIENT_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets';

export interface OpenAIDirectDeps extends CallDeps {
  /** How it sounds, as `session` fields (`soundConfig` of the OpenAI engine description). */
  soundConfig?: Record<string, unknown>;
  /** The account's OpenAI Realtime key. It never leaves the host. */
  apiKey: KeySource;
  model: string;
  voice?: string;
  transcribeModel?: string;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  /** Test seam: override the client secrets URL. */
  secretsUrl?: string;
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
  return s instanceof VoiceCall && s.takesDirect();
}

class OpenAIDirectAdapter implements EngineAdapter {
  readonly label = 'openai-direct';
  readonly errorCode = 'openai_unavailable';
  private tokens: EngineTokens = ZERO_TOKENS;
  /** The user's words in the chat, one message per spoken item. */
  private readonly userTurns = new Map<string, VoiceTurnWriter>();
  /** The voice's words in the chat, one message per reply. */
  private readonly replyTurns = new Map<string, VoiceTurnWriter>();
  /**
   * The voice's words, while the user is speaking or their words have not landed:
   * the chat reads in order (what was said, then what was answered).
   */
  private readonly heldReplies = new Map<string, AudioDirectTranscriptEvent>();
  /**
   * A text the user did not say is with the provider: `given` to the surface, or `answered`, once a reply has begun
   * since. The user speaking after that is what the next reply is for; before it, which is first is not known.
   */
  private unasked?: 'given' | 'answered' | undefined;
  /** Texts to read out, until nobody is talking. */
  private toRead: string[] = [];

  constructor(
    private readonly host: VoiceCall,
    private readonly deps: OpenAIDirectDeps,
  ) {}

  /** What the provider refused or failed with: the limit it means, or the failure as it is. */
  private fail(code: string | undefined, message: string): void {
    this.host.failure.failWith(
      providerLimitFrom('openai', { errorCode: code, text: message }),
      message,
    );
  }

  async open(): Promise<void> {
    try {
      await this.mint();
    } catch (err) {
      const limit = providerLimitFrom('openai', { text: (err as Error).message });
      throw limit ? new ProviderLimitError(limit) : err;
    }
  }

  openFailed(err: Error): string {
    return err.message;
  }

  /** Mint the client secret with everything the voice is told fixed in it, and hand it to the surface. */
  private async mint(): Promise<void> {
    const instructions = this.host.instructions(await this.host.readChat());
    if (this.host.closed) return;
    const tools = this.host.declareTools({ provider: 'openai' });
    // The full text, so what the voice was told can be read back from the log.
    this.host.log('instructions', { instructions });
    const session = realtimeSession({
      instructions,
      tools,
      ...(this.deps.voice !== undefined ? { voice: this.deps.voice } : {}),
      ...(this.deps.transcribeModel !== undefined
        ? { transcribeModel: this.deps.transcribeModel }
        : {}),
      ...(this.deps.soundConfig !== undefined ? { soundConfig: this.deps.soundConfig } : {}),
    });
    const res = await (this.deps.fetchImpl ?? fetch)(this.deps.secretsUrl ?? CLIENT_SECRETS_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await requireKey(this.deps.apiKey, 'OpenAI')}`,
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
    if (this.host.closed) return;
    if (!res.ok || typeof body.value !== 'string') {
      this.fail(
        body.error?.code,
        `OpenAI could not start a Realtime session (${res.status}): ${body.error?.message ?? 'no detail'}`,
      );
      return;
    }
    this.deps.sendAudio({
      type: 'audio.direct_session',
      sessionId: this.host.sessionId,
      provider: 'openai',
      model: this.deps.model,
      clientSecret: body.value,
      expiresAt:
        typeof body.expires_at === 'number'
          ? body.expires_at * 1000
          : this.host.now() + CLIENT_SECRET_TTL_SECONDS * 1000,
    });
  }

  takeMic(): never {
    throw new Error('this call runs between the surface and OpenAI; the host takes no audio');
  }

  speakAbout(text: string): void {
    this.say(text, false);
  }

  isIdle(): boolean {
    return this.host.getState() === 'listening';
  }

  reloadTools(): string {
    return 'the voice keeps the tools it started the call with; the next call has the new ones';
  }

  onDirectFrame(frame: DirectSurfaceFrame): void {
    if (this.host.closed || this.host.failure.fatal) return;
    switch (frame.type) {
      case 'audio.state':
        this.onState(frame.state);
        return;
      case 'audio.direct_tool_call':
        void this.onToolCall(frame);
        return;
      case 'audio.direct_transcript':
        if (frame.role === 'user') this.onUserWords(frame);
        else this.onReplyWords(frame);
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
    // The surface goes from speaking to listening when a reply has played out, and to
    // anything else when the user cut it off.
    if (this.host.getState() === 'speaking' && next !== 'speaking') {
      if (next === 'listening') this.host.call.approval.replyEnded();
      else this.host.call.approval.drop();
    }
    this.host.noteState(next);
    if (next === 'transcribing') {
      this.host.userSpeaking();
      if (this.unasked === 'answered') this.unasked = undefined;
    } else if (next !== 'listening' && this.unasked === 'given') this.unasked = 'answered';
    this.readOut();
    if (next !== 'connecting' && !this.host.live) this.host.attachCall();
    else this.host.call.flush();
  }

  /** The voice agent's own tools, answered here; the answer goes back to the surface for the provider. */
  private async onToolCall(frame: AudioDirectToolCallEvent): Promise<void> {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(frame.arguments) as Record<string, unknown>;
    } catch {
      /* the tool reports the missing arguments itself */
    }
    const { result } = await this.host.callTool(frame.name, args, {
      spoken: this.unasked === undefined,
    });
    if (this.host.closed || this.host.failure.fatal) return;
    this.deps.sendAudio({
      type: 'audio.direct_tool_result',
      sessionId: this.host.sessionId,
      callId: frame.callId,
      output: JSON.stringify({ result }),
    });
    // The surface asks for the reply to it at once: nothing else is said first.
    if (this.isIdle()) this.host.noteState('thinking');
  }

  private onUserWords(frame: AudioDirectTranscriptEvent): void {
    let turn = this.userTurns.get(frame.itemId);
    if (turn === undefined && frame.text !== '') {
      turn = this.deps.timeline.beginTurn(this.host.call.chatId, 'user');
      this.userTurns.set(frame.itemId, turn);
    }
    turn?.set(frame.text);
    if (!frame.final) return;
    this.userTurns.delete(frame.itemId);
    this.host.userSaid(frame.text, { finished: true, turn });
    this.releaseHeldReplies();
  }

  private releaseHeldReplies(): void {
    for (const held of this.heldReplies.values()) this.onReplyWords(held);
    this.heldReplies.clear();
  }

  private onReplyWords(frame: AudioDirectTranscriptEvent): void {
    if (this.host.awaitingWords) {
      this.heldReplies.set(frame.itemId, frame);
      return;
    }
    let turn = this.replyTurns.get(frame.itemId);
    if (turn === undefined) {
      if (frame.text === '') return;
      turn = this.deps.timeline.beginTurn(this.host.call.chatId, 'assistant');
      this.replyTurns.set(frame.itemId, turn);
    }
    turn.set(frame.cut === true ? cutText(frame.text) : frame.text);
    if (frame.final || frame.cut === true) {
      turn.finish();
      this.replyTurns.delete(frame.itemId);
    }
  }

  interruptReply(): never {
    throw new Error('a direct call is not behind the hands-free gate');
  }

  async injectTranscript(text: string): Promise<void> {
    if (this.host.live) this.say(text, false);
  }

  /** An out-of-band reply that reads `text` out and is not kept as conversation. */
  async speak(text: string): Promise<void> {
    if (!this.host.live) return;
    this.toRead.push(text);
    this.readOut();
  }

  private readOut(): void {
    if (this.toRead.length > 0 && this.isIdle()) this.say(this.toRead.shift()!, true);
  }

  /** Have the voice reply to a text the user did not say. The call is not quiet again until the surface says so. */
  private say(text: string, verbatim: boolean): void {
    this.unasked = 'given';
    this.host.noteState('thinking');
    this.deps.sendAudio({
      type: 'audio.direct_say',
      sessionId: this.host.sessionId,
      text,
      verbatim,
    });
  }

  engineCosting(): EngineCosting {
    return { backend: 'openai', model: this.deps.model, tokens: this.tokens, stt: null };
  }

  settle(): void {
    this.releaseHeldReplies();
    for (const turn of [...this.userTurns.values(), ...this.replyTurns.values()]) turn.finish();
  }

  close(): void {}
}

export function openOpenAIDirect(
  init: SessionInit,
  deps: OpenAIDirectDeps,
): VoiceCall<OpenAIDirectAdapter> {
  return new VoiceCall(init, deps, (host) => new OpenAIDirectAdapter(host, deps));
}
