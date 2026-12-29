// Gemini Live as a voice agent engine (spec/07 § Voice, the `gemini` backend).
//
// One hosted speech-to-speech session: the host relays the surface's mic PCM to
// Gemini Live and plays back the audio it returns. Everything about the call
// itself is the shared VoiceCall; this file is Gemini's protocol.
//
// Gemini's own activity detection hears the user start and stop and interrupts
// its own reply, so a call adds no gate, VAD or utterance cap. In hands-free the
// audio server's gate holds the mic and hands this session only the words of an
// addressed utterance (`injectTranscript`).
//
// Gemini's record of its reply cannot be cut by the client: when it hears the
// user it keeps what it had already sent the host, which runs ahead of what the
// user heard. Only the reply written into the chat is cut to what was heard. A
// reply Gemini has finished but the surface is still playing is a barge-in the
// host makes itself.
//
// Model: `gemini-2.5-flash-native-audio-preview-12-2025`, the documented Live API
// native-audio model on 2026-09-16 (https://ai.google.dev/gemini-api/docs/live-api).

import { requireKey, type KeySource } from './keySource.js';
import { providerLimitFrom, ProviderLimitError } from './providerLimits.js';
import { isRecoverableClose } from './providerClose.js';
import type { CallCarry } from './voiceAgentCall.js';
import { WebSocket as WsImpl, type WebSocket as WsSocket } from 'ws';
import type { AudioVideoFrameEvent, SharpnessSpec, VideoSharpness } from '@patch/wire/audio';
import { mergeConfig, modeRequiresAddress, VIDEO_SHARPNESS } from '@patch/wire/audio';
import type { SessionInit } from './session.js';
import type { VoiceTurnWriter } from './voice-session-like.js';
import { addTokens, ZERO_TOKENS, type EngineCosting, type EngineTokens } from './voiceCost.js';
import { PASS_TO_AGENT_TOOL_NAME, SEND_TO_CHAT_TOOL_NAME } from './voiceAgent.js';
import type { DeclaredTool } from './voiceAgentCall.js';
import type { CallDeps, EngineAdapter } from './engineAdapter.js';
import { pcmFromBase64, VoiceCall } from './voiceCall.js';

/** The documented Gemini Live native-audio model as of 2026-09-16. */
export const DEFAULT_GEMINI_LIVE_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025';

/**
 * The Live API's WebSocket, on v1beta. Affective dialog
 * (`generationConfig.enableAffectiveDialog`, Settings' "Match my tone") is a
 * v1beta field too (checked against the Live API guide on 2026-11-28; it was
 * v1alpha only when first added), and Gemini 2.5 Flash Live is the only model
 * that takes it: another model refuses the session, which is reported.
 */
function bidiGenerateContentUrl(apiKey: string): string {
  return (
    'wss://generativelanguage.googleapis.com/ws/' +
    `google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`
  );
}

export interface GeminiLiveDeps extends CallDeps {
  sendBinary: (pcm: Int16Array) => void;
  onSessionEnded: (carry: CallCarry) => void;
  /** How it sounds, as `setup` fields (`soundConfig` of the Gemini engine description). */
  soundConfig?: Record<string, unknown>;
  /** How sharp the call's video frames are (`videoSharpness`); sets Gemini's `mediaResolution`. */
  videoSharpness: VideoSharpness;
  /** GEMINI_API_KEY. The caller must have already refused to construct this without one. */
  apiKey: KeySource;
  /** Defaults to {@link DEFAULT_GEMINI_LIVE_MODEL}. */
  model?: string;
  /** The prebuilt voice to speak in (`geminiVoice`). Absent: Gemini's own default. */
  voice?: string;
  /** Test seam: substitute the WebSocket constructor. */
  wsCtor?: new (url: string) => WsSocket;
  /** Test seam: override the connect URL entirely. */
  wsUrl?: string;
}

/** The Gemini Live wire shapes this module actually sends/reads. Not exhaustive — Gemini's schema has far more fields than we use. */
interface GeminiSetupMessage {
  setup: {
    model: string;
    generationConfig: {
      responseModalities: ['AUDIO'];
      speechConfig?: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
      enableAffectiveDialog?: boolean;
      mediaResolution: SharpnessSpec['geminiResolution'];
    };
    systemInstruction: { parts: [{ text: string }] };
    tools?: [{ functionDeclarations: GeminiFunctionDeclaration[] }];
    realtimeInputConfig: {
      automaticActivityDetection: {
        endOfSpeechSensitivity: 'END_SENSITIVITY_LOW';
        silenceDurationMs: number;
      };
    };
    inputAudioTranscription: Record<string, never>;
    outputAudioTranscription: Record<string, never>;
    contextWindowCompression: { slidingWindow: Record<string, never> };
  };
}
interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  behavior: 'NON_BLOCKING';
}
interface GeminiServerMessage {
  setupComplete?: Record<string, unknown>;
  serverContent?: {
    modelTurn?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> };
    turnComplete?: boolean;
    interrupted?: boolean;
    /** Comes in pieces, in no order with the reply. `finished` is in Google's SDK types, not in the v1beta schema. */
    inputTranscription?: { text?: string; finished?: boolean };
    outputTranscription?: { text?: string };
  };
  usageMetadata?: GeminiUsageMetadata;
  toolCall?: {
    functionCalls?: Array<{ id: string; name: string; args?: Record<string, unknown> }>;
  };
  toolCallCancellation?: { ids?: string[] };
  /** Gemini is about to end the session at its limit. */
  goAway?: { timeLeft?: string };
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  responseTokenCount?: number;
  promptTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
  responseTokensDetails?: Array<{ modality?: string; tokenCount?: number }>;
}

/** One Gemini usage report, by kind. */
export function geminiUsageTokens(u: GeminiUsageMetadata): EngineTokens {
  const by = (details: GeminiUsageMetadata['promptTokensDetails'], modality: string): number =>
    (details ?? [])
      .filter((d) => d.modality === modality)
      .reduce((n, d) => n + (d.tokenCount ?? 0), 0);
  return {
    textIn: by(u.promptTokensDetails, 'TEXT'),
    audioIn: by(u.promptTokensDetails, 'AUDIO'),
    imageIn: by(u.promptTokensDetails, 'IMAGE') + by(u.promptTokensDetails, 'VIDEO'),
    cachedIn: u.cachedContentTokenCount ?? 0,
    textOut: by(u.responseTokensDetails, 'TEXT'),
    audioOut: by(u.responseTokensDetails, 'AUDIO'),
  };
}

/**
 * Silence Gemini's server-side VAD waits for before it ends the user's turn.
 * People pause on "uh/um" mid-sentence; the default (a few hundred ms) ends the
 * turn on every pause and the model answers the fragment.
 */
export const END_OF_SPEECH_SILENCE_MS = 1800;

/** 20 ms of digital silence: the keepalive's audio in hands-free. */
const SILENT_FRAME_B64 = Buffer.alloc(640).toString('base64');

/** A NON_BLOCKING declaration for one of the voice's tools. */
function geminiTool(t: DeclaredTool): GeminiFunctionDeclaration {
  return {
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    behavior: 'NON_BLOCKING',
  };
}

function buildSetupMessage(
  model: string,
  tools: GeminiFunctionDeclaration[],
  instructions: string,
  voiceName: string | undefined,
  sound: Record<string, unknown>,
  sharpness: VideoSharpness,
): GeminiSetupMessage {
  const message: GeminiSetupMessage = {
    setup: {
      model,
      generationConfig: {
        responseModalities: ['AUDIO'],
        mediaResolution: VIDEO_SHARPNESS[sharpness].geminiResolution,
        ...(voiceName !== undefined
          ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } }
          : {}),
      },
      systemInstruction: { parts: [{ text: instructions }] },
      ...(tools.length > 0 ? { tools: [{ functionDeclarations: tools }] } : {}),
      realtimeInputConfig: {
        automaticActivityDetection: {
          endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
          silenceDurationMs: END_OF_SPEECH_SILENCE_MS,
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Needed only so a call outlasts Gemini's audio session cap; no trigger or target is set, so Google's defaults apply (spec/07 § Call cost).
      contextWindowCompression: { slidingWindow: {} },
    },
  };
  return { setup: mergeConfig(message.setup, sound) };
}

class GeminiLiveAdapter implements EngineAdapter {
  readonly label = 'gemini-live';
  readonly errorCode = 'gemini_unavailable';
  private ws?: WsSocket;
  // --- what has happened this turn ---
  private turnHadInput = false;
  private turnHadAudioOut = false;
  /** The user spoke over the model this turn: the reply it was cut off from is not lost. */
  private turnInterrupted = false;
  /** The gate cut the reply: what Gemini still says of that turn is not played or written. */
  private droppingReply = false;
  /** The turn called a tool: its speech comes with the tool's answer, in the next turn. */
  private turnHadToolCall = false;
  private inputTranscriptBuf = '';
  /** Gemini marked the last piece of the user's words as the end of them. */
  private inputFinished = false;
  private userWritten = false;
  /** The user's words this turn, in the chat from their first words and grown as they stream. */
  private userTurn?: VoiceTurnWriter;
  private turnStartedAt = 0;
  private turnModelText = '';
  private turnAudioChunks = 0;
  private turnSeq = 0;
  /** The model is speaking about a push (an agent's answer sent as a message), not answering the user. */
  private relaying = false;
  private relayHadOutput = false;
  /**
   * What Gemini is answering when it is not the user: a text Patch gave it (`text`), or what a tool
   * called in such a turn said (`tool`). Gemini does not say what a turn answers, so it is counted here.
   */
  private unasked?: 'text' | 'tool' | undefined;
  /** Texts Patch gave it while a turn was still going: each is answered after that one ends. */
  private textsToCome = 0;
  // --- usage (spec/07 § Call cost) ---
  private turnUsage?: EngineTokens;
  private turnContextTokens = 0;
  private tokens: EngineTokens = ZERO_TOKENS;

  constructor(
    private readonly host: VoiceCall,
    private readonly deps: GeminiLiveDeps,
  ) {}

  private get model(): string {
    return this.deps.model ?? DEFAULT_GEMINI_LIVE_MODEL;
  }

  async open(): Promise<void> {
    try {
      await this.connect();
    } catch (err) {
      const limit = providerLimitFrom('gemini', { text: (err as Error).message });
      throw limit ? new ProviderLimitError(limit) : err;
    }
  }

  openFailed(err: Error): string {
    this.host.log('failed to open native session', { err: err.message }, 'error');
    return `native voice session failed to open: ${err.message}`;
  }

  private async connect(): Promise<void> {
    const url =
      this.deps.wsUrl ?? bidiGenerateContentUrl(await requireKey(this.deps.apiKey, 'Gemini'));
    const Ctor = this.deps.wsCtor ?? (WsImpl as unknown as new (url: string) => WsSocket);
    const ws = new Ctor(url);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err: Error) => reject(err));
    });
    ws.on('message', (data: Buffer | string) => this.onWsMessage(data));
    ws.on('close', (code: number, reason: Buffer | string) => this.onWsClose(code, reason));
    ws.on('error', (err: Error) => this.host.log('ws error', { err: err.message }, 'warn'));
    const instructions = this.host.instructions(await this.host.readChat());
    const tools = this.host.declareTools({ provider: 'gemini' }).map(geminiTool);
    // The full text, so what the voice was told can be read back from the log.
    this.host.log('instructions', { chars: instructions.length, instructions });
    const configured = this.host.awaitSetup();
    ws.send(
      JSON.stringify(
        buildSetupMessage(
          this.model,
          tools,
          instructions,
          this.deps.voice,
          this.deps.soundConfig ?? {},
          this.deps.videoSharpness,
        ),
      ),
    );
    await configured;
    this.host.markReady();
  }

  takeMic(pcm: Int16Array): () => void {
    // Encoded now: `pcm` is a caller-owned view, sometimes a slice of a pooled receive buffer.
    const b64 = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
    return () => this.sendAudioChunk(b64);
  }

  // Gemini closes a session after about two minutes with nothing from the client. In
  // hands-free no mic audio reaches it, so a frame of digital silence every beat is its
  // audio: about half an audio token a beat, and not speech, so it starts no turn.
  keepaliveBeat(): void {
    if (modeRequiresAddress(this.host.getMode())) this.sendAudioChunk(SILENT_FRAME_B64);
  }

  private sendAudioChunk(b64: string): void {
    this.sendRealtime({ audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } }, 'mic');
  }

  /** One camera or screen frame as a still; one that arrives before setup is dropped, the next follows. */
  onVideoFrame(frame: AudioVideoFrameEvent): void {
    if (!this.host.live) return;
    this.sendRealtime({ video: { data: frame.data, mimeType: frame.mimeType } }, 'video');
  }

  /** Gemini needs nothing when the camera or share starts or stops; the log keeps it. */
  onVideoState(on: boolean): void {
    this.host.log(on ? 'video on' : 'video off');
  }

  private sendRealtime(input: Record<string, unknown>, what: string): void {
    try {
      this.ws?.send(JSON.stringify({ realtimeInput: input }));
    } catch (err) {
      this.host.log(`${what} send failed`, { err: (err as Error).message }, 'warn');
    }
  }

  speakAbout(text: string): void {
    this.relaying = true;
    this.relayHadOutput = false;
    this.giveText(text, 'push sent as a message', { chars: text.length });
  }

  /** Give Gemini a text the user did not say. It answers it as if they had, so its turn is kept apart. */
  private giveText(text: string, what: string, fields: Record<string, unknown> = {}): void {
    const inTurn =
      this.turnHadInput ||
      this.turnStartedAt !== 0 ||
      this.turnHadToolCall ||
      this.unasked === 'text';
    if (inTurn) this.textsToCome += 1;
    else this.unasked = 'text';
    this.sendFrame(userTurn(text), what, fields);
  }

  /** A turn ended: whether the next one still answers something the user did not say. */
  private nextTurnIsFor(): 'text' | 'tool' | undefined {
    if (this.textsToCome > 0) {
      this.textsToCome -= 1;
      return 'text';
    }
    if (this.unasked === undefined) return undefined;
    // One that called a tool goes on when it is answered, and one that said nothing may not have begun.
    return this.turnHadToolCall || this.turnStartedAt === 0 ? 'tool' : undefined;
  }

  /** Nobody is talking and no result is being spoken: a result can be said without cutting anyone off. */
  isIdle(): boolean {
    return (
      !this.relaying &&
      !this.turnHadInput &&
      !this.turnHadAudioOut &&
      this.inputTranscriptBuf === ''
    );
  }

  // Gemini Live fixes a session's tools in its setup message and has no frame to change them.
  reloadTools(): string {
    return 'Gemini cannot change tools during a call; the next call has them';
  }

  // --- what Gemini sends ----------------------------------------------------------

  private onWsMessage(data: Buffer | string): void {
    let msg: GeminiServerMessage;
    try {
      msg = JSON.parse(
        typeof data === 'string' ? data : data.toString('utf8'),
      ) as GeminiServerMessage;
    } catch (err) {
      this.host.log('bad json from server', { err: (err as Error).message }, 'warn');
      return;
    }
    if (msg.setupComplete) {
      this.host.log('setup complete');
      this.host.setupDone();
      return;
    }
    if (msg.goAway) {
      // Gemini is about to close this session: move the call now, while the
      // old connection is still up, rather than waiting for the close.
      this.host.log('session limit coming', { timeLeft: msg.goAway.timeLeft });
      this.host.failure.sessionEnded();
      return;
    }
    // Anything the host has no handling for is still worth seeing (session resumption…).
    const unhandled = Object.keys(msg).filter(
      (k) => !['serverContent', 'usageMetadata', 'toolCall', 'toolCallCancellation'].includes(k),
    );
    if (unhandled.length > 0) this.host.log('server message', { keys: unhandled });
    if (msg.usageMetadata) {
      this.turnUsage = geminiUsageTokens(msg.usageMetadata);
      this.turnContextTokens = msg.usageMetadata.promptTokenCount ?? 0;
    }
    if (msg.toolCall?.functionCalls) {
      this.host.log('tool call', {
        calls: msg.toolCall.functionCalls.map((c) => ({ id: c.id, name: c.name, args: c.args })),
      });
      this.turnHadToolCall = true;
      for (const call of msg.toolCall.functionCalls) void this.handleToolCall(call);
    }
    if (msg.toolCallCancellation) {
      // Gemini says these calls should not have run. A hand-off is answered at once,
      // so nothing waits on Gemini here: the agent's answer is still pushed as a message.
      this.host.log(
        'tool call cancelled by the server',
        { ids: msg.toolCallCancellation.ids },
        'warn',
      );
    }
    if (msg.serverContent) this.onServerContent(msg.serverContent);
  }

  private onServerContent(sc: NonNullable<GeminiServerMessage['serverContent']>): void {
    const signals = Object.keys(sc).filter(
      (k) => !['modelTurn', 'inputTranscription', 'outputTranscription'].includes(k),
    );
    if (signals.length > 0) this.host.log('server content', { signals, relaying: this.relaying });
    // Gemini transcribes audio with no speech as "<noise>", and sometimes as a bare "." —
    // neither opens a turn: a first transcript with no letter or digit in it is not input.
    // (Punctuation arriving after words is kept — it belongs to them.)
    const heardRaw = sc.inputTranscription?.text?.replace(/<noise>/gi, '');
    const heard =
      heardRaw !== undefined && (this.turnHadInput || /[\p{L}\p{N}]/u.test(heardRaw))
        ? heardRaw
        : '';
    if (heard) {
      if (!this.turnHadInput) {
        this.host.log('user speaking');
        if (this.host.replies.playing()) this.host.bargeIn();
      }
      if (this.unasked === 'tool') this.unasked = undefined;
      this.inputTranscriptBuf += heard;
      this.turnHadInput = true;
      if (this.host.getState() === 'listening') this.host.setState('transcribing');
      this.userTurn ??= this.deps.timeline.beginTurn(this.host.call.chatId, 'user');
      this.userTurn.set(this.inputTranscriptBuf);
      this.deps.sendAudio({
        type: 'audio.transcript_partial',
        sessionId: this.host.sessionId,
        text: this.inputTranscriptBuf.trim(),
      });
    }
    if (sc.inputTranscription) this.inputFinished = sc.inputTranscription.finished === true;
    if (sc.interrupted) {
      // Gemini's own activity detection heard the user speak over its reply.
      this.host.bargeIn();
      this.droppingReply = false;
      this.turnHadAudioOut = false;
      this.turnInterrupted = true;
    }
    const parts = sc.modelTurn?.parts ?? [];
    const hasAudio = parts.some((p) => p.inlineData?.data);
    const outText = sc.outputTranscription?.text;
    if ((hasAudio || outText) && this.turnStartedAt === 0) {
      this.turnStartedAt = this.host.now();
      this.host.log('model speaking', { prompted: this.turnHadInput, relaying: this.relaying });
    }
    if (outText) this.turnModelText += outText;
    // The user's words go into the chat ahead of the reply, though more may still come.
    if (hasAudio || outText) this.commitUserWords();
    if (this.relaying && (hasAudio || outText)) this.relayHadOutput = true;
    // Everything the voice says is written into the chat, including its words about an
    // agent's answer: what the voice made of it is a separate thing the user heard.
    if (outText && !this.droppingReply) this.host.replies.spoken().append(outText);
    for (const part of parts) {
      const inline = part.inlineData;
      if (!inline?.data || this.droppingReply) continue;
      this.turnHadAudioOut = true;
      this.turnAudioChunks += 1;
      this.host.playChunk(pcmFromBase64(inline.data));
    }
    if (sc.turnComplete) this.endTurn();
  }

  /** The model's whole answer to this turn was punctuation: it said nothing and meant to. */
  private modelDeclinedToAnswer(): boolean {
    const said = this.turnModelText.trim();
    return said !== '' && !/[\p{L}\p{N}]/u.test(said);
  }

  /** The model finished a turn: close it out for the chat, the surface and the usage count. */
  private endTurn(): void {
    this.turnSeq += 1;
    this.host.log('turn', {
      seq: this.turnSeq,
      user: this.inputTranscriptBuf.trim(),
      model: this.turnModelText.trim(),
      audioChunks: this.turnAudioChunks,
      speakingMs: this.turnStartedAt === 0 ? 0 : this.host.now() - this.turnStartedAt,
      prompted: this.turnHadInput,
      relaying: this.relaying,
    });
    this.commitUserWords();
    this.host.replies.finish();
    if (this.turnUsage) {
      // What the provider held for this turn, so cost growth shows in the log.
      this.host.log('context', { seq: this.turnSeq, contextTokens: this.turnContextTokens });
      this.tokens = addTokens(this.tokens, this.turnUsage);
      this.turnUsage = undefined;
    }
    if (this.relaying) {
      // This turn was the model speaking an agent result. If it said nothing, the
      // result was lost between the host and the speaker.
      if (!this.relayHadOutput)
        this.host.failure.report('the model did not speak the hand-off result');
      this.relaying = false;
    }
    // A turn that had audible user input but produced no audio has lost its reply
    // somewhere. A turn that called a tool speaks when the tool's answer comes back.
    if (
      this.turnHadInput &&
      !this.turnHadAudioOut &&
      !this.turnInterrupted &&
      !this.turnHadToolCall
    ) {
      if (this.modelDeclinedToAnswer()) {
        // Gemini heard something it could not make speech of (background noise it
        // transcribed as a stray fragment) and answered with bare punctuation: the model
        // choosing silence, not a lost reply.
        this.host.log(
          'the model answered what it heard with no words and no audio',
          { heard: this.inputTranscriptBuf.trim(), model: this.turnModelText.trim() },
          'warn',
        );
      } else {
        this.host.failure.report('native voice turn produced no TTS audio for the surface');
      }
    }
    this.deps.sendAudio({ type: 'audio.tts_end', sessionId: this.host.sessionId });
    this.unasked = this.nextTurnIsFor();
    this.inputTranscriptBuf = '';
    this.inputFinished = false;
    this.turnHadInput = false;
    this.turnHadAudioOut = false;
    this.turnInterrupted = false;
    this.droppingReply = false;
    this.userWritten = false;
    this.userTurn = undefined;
    this.turnStartedAt = 0;
    this.turnModelText = '';
    this.turnAudioChunks = 0;
    this.turnHadToolCall = false;
    this.host.setState('listening');
    this.host.call.flush();
  }

  /** Settle the utterance in the chat, once, and tell the surface it is final. */
  private commitUserWords(): void {
    if (!this.turnHadInput || this.userWritten) return;
    this.userWritten = true;
    const text = this.inputTranscriptBuf.trim();
    if (text.length === 0) return;
    this.host.userSaid(text, { finished: this.inputFinished, turn: this.userTurn });
  }

  /** Hands-free: the shared gate heard the user speak over the reply. Gemini has no message to cancel one, so the rest is dropped here. */
  interruptReply(): void {
    if (!this.host.replyAudible) return;
    this.host.bargeIn();
    this.turnInterrupted = true;
    this.droppingReply = true;
  }

  // --- tools ------------------------------------------------------------------------

  /** Answer one tool call. `WHEN_IDLE` lets the model finish what it is saying first. */
  private answerTool(
    callId: string,
    name: string,
    result: string,
    scheduling: 'INTERRUPT' | 'WHEN_IDLE',
  ): void {
    this.host.log(`tool answered (${name})`, { callId, chars: result.length, result });
    this.sendFrame(
      {
        toolResponse: {
          functionResponses: [{ id: callId, name, response: { result, scheduling } }],
        },
      },
      `tool response (${name})`,
      { callId, scheduling },
    );
  }

  private async handleToolCall(call: {
    id: string;
    name: string;
    args?: Record<string, unknown>;
  }): Promise<void> {
    const handoff = call.name === PASS_TO_AGENT_TOOL_NAME || call.name === SEND_TO_CHAT_TOOL_NAME;
    if (handoff) {
      // The chat reads in order: what the user said, what the voice said, then the hand-off.
      this.commitUserWords();
      this.host.replies.finish();
    }
    const { result } = await this.host.callTool(call.name, call.args ?? {}, {
      spoken: this.unasked === undefined,
    });
    if (this.host.closed || !this.ws) return;
    // "received" lets the model finish its sentence and then say it has passed it on;
    // anything else is what it was asking for, so it answers now.
    this.answerTool(call.id, call.name, result, handoff ? 'WHEN_IDLE' : 'INTERRUPT');
  }

  /** Send one JSON frame to Gemini, logging what it was. */
  private sendFrame(frame: unknown, what: string, fields: Record<string, unknown> = {}): void {
    if (!this.ws) return;
    try {
      this.ws.send(JSON.stringify(frame));
      this.host.log(`sent: ${what}`, fields);
    } catch (err) {
      this.host.log(
        'failed to send a frame to Gemini',
        { err: (err as Error).message, what },
        'error',
      );
    }
  }

  // --- the end ------------------------------------------------------------------------

  private onWsClose(code?: number, reason?: Buffer | string): void {
    if (this.host.closed) return;
    const why = typeof reason === 'string' ? reason : reason?.toString('utf8');
    this.host.log('ws closed', { code, why }, 'warn');
    const limit = providerLimitFrom('gemini', { wsCode: code, text: why });
    if (!limit && this.host.live && isRecoverableClose({ wsCode: code, text: why })) {
      this.host.failure.sessionEnded();
      return;
    }
    this.host.failure.failWith(
      limit,
      `Gemini Live closed the session (code ${code ?? 'unknown'}${why ? `: ${why}` : ''})`,
    );
    // Closed instead of completing setup (a rejected model or key): already reported above.
    this.host.setupFailed(new Error('Gemini Live closed the session'));
  }

  async injectTranscript(text: string): Promise<void> {
    if (!this.host.live) return;
    if (this.unasked === 'tool') this.unasked = undefined;
    this.sendFrame(userTurn(text), 'transcript injected');
  }

  /**
   * Gemini Live has no raw "say exactly this" primitive short of its separate TTS-only
   * models, so the live model is told to read the text out: audibly close, not
   * byte-identical prosody.
   */
  async speak(text: string): Promise<void> {
    if (this.host.live) {
      this.giveText(
        `Say exactly the following out loud, verbatim, and nothing else: ${text}`,
        'speak',
      );
    }
  }

  engineCosting(): EngineCosting {
    const tokens = this.turnUsage ? addTokens(this.tokens, this.turnUsage) : this.tokens;
    return { backend: 'gemini', model: this.model, tokens, stt: null };
  }

  close(): void {
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
  }
}

/** A text turn from the user's side, which Gemini answers like a spoken one. */
function userTurn(text: string): unknown {
  return { clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } };
}

export function openGeminiLive(
  init: SessionInit,
  deps: GeminiLiveDeps,
): VoiceCall<GeminiLiveAdapter> {
  return new VoiceCall(init, deps, (host) => new GeminiLiveAdapter(host, deps));
}
