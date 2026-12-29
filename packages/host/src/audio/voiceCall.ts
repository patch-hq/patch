// One voice agent call, whichever engine runs it (spec/07 § Voice).
//
// `VoiceCall` is the session the audio server holds: the state the surface sees,
// the mic queue, failures and the provider's session limit, the replies as the
// user hears them, the voice's tools, and the link to the chat
// (voiceAgentCall.ts). The engine is an {@link EngineAdapter} that only speaks
// its provider's protocol; it tells the call what happened through the
// `VoiceCall` it is given.

import type { AudioSessionMode, AudioVideoFrameEvent, VoiceHandoff } from '@patch/wire/audio';
import { ChatLookupError } from './chatLookup.js';
import { CallFailure } from './callFailure.js';
import { mayUseTool, SpeakerGate, TOO_SHORT_TO_TELL } from './deviceVoice.js';
import { Keepalive } from './keepalive.js';
import {
  LIST_CARDS_TOOL_NAME,
  LIST_SCREENS_TOOL_NAME,
  LIST_TIMERS_TOOL_NAME,
  MANAGER_QUICK_TOOLS,
  MANAGER_QUICK_TOOL_NAMES,
  managerHostedInstruction,
  TV_STATUS_TOOL_NAME,
} from './managerVoice.js';
import { ProviderLimitError } from './providerLimits.js';
import { ReplyLine, type ReplyCut } from './replyLine.js';
import type { SessionInit, SessionState } from './session.js';
import type { VoiceProvider } from './toolSchemas.js';
import {
  CHAT_STATUS_TOOL_NAME,
  CHECK_STATUS_TOOL_NAME,
  FIND_CHATS_TOOL_NAME,
  LIST_OPEN_CHATS_TOOL_NAME,
  LOOK_BACK_TOOL_NAME,
  PASS_TO_AGENT_TOOL_NAME,
  SEND_TO_CHAT_TOOL_NAME,
  voiceAgentInstructions,
} from './voiceAgent.js';
import { VoiceAgentCall, type DeclaredTool } from './voiceAgentCall.js';
import type { EngineCosting } from './voiceCost.js';
import type { CallDeps, EngineAdapter, ReplyFor, ToolOutcome } from './engineAdapter.js';
import type { DirectSurfaceFrame } from './openai-direct.js';
import type { VoiceSessionLike, VoiceTurnWriter } from './voice-session-like.js';
import { WhoseReply, type Said } from './whoseReply.js';

export type { CallDeps, EngineAdapter, ReplyFor, ToolOutcome } from './engineAdapter.js';

/** The tools that only read. Every other one, an MCP server's too, may do something, and waits for the person's words. */
const READING_TOOLS: ReadonlySet<string> = new Set([
  CHECK_STATUS_TOOL_NAME,
  LOOK_BACK_TOOL_NAME,
  FIND_CHATS_TOOL_NAME,
  LIST_OPEN_CHATS_TOOL_NAME,
  CHAT_STATUS_TOOL_NAME,
  LIST_TIMERS_TOOL_NAME,
  LIST_SCREENS_TOOL_NAME,
  LIST_CARDS_TOOL_NAME,
  TV_STATUS_TOOL_NAME,
]);

export class VoiceCall<A extends EngineAdapter = EngineAdapter> implements VoiceSessionLike {
  readonly adapter: A;
  readonly call: VoiceAgentCall;
  readonly replies: ReplyLine;
  readonly now: () => number;
  private mode: AudioSessionMode;
  private current: SessionState = 'connecting';
  private ready = false;
  private shut = false;
  readonly failure: CallFailure;
  private micFrames = 0;
  private micSamples = 0;
  private turns = 0;
  private readonly startedAt: number;
  private micQueue: Array<() => void | Promise<void>> = [];
  private setupWaiter?: { resolve: () => void; reject: (err: Error) => void };
  private readonly keepalive: Keepalive;
  /** The user has spoken, `due` times, and their words are not in yet. */
  private pendingWords:
    | { settled: Promise<boolean>; settle: (said: boolean) => void; due: number }
    | undefined;
  /** The user's last words were a permission's answer and are used up. */
  private wordsUsed = false;
  /** Who is speaking and what that lets them have (deviceVoice.ts). */
  readonly gate: SpeakerGate;
  readonly whose = new WhoseReply();

  constructor(
    readonly init: SessionInit,
    readonly deps: CallDeps,
    makeAdapter: (host: VoiceCall) => A,
  ) {
    this.now = deps.now ?? Date.now;
    this.startedAt = this.now();
    this.mode = init.mode ?? 'call';
    this.gate = deps.gate ?? SpeakerGate.unwired(init.surfaceKind, init.surfaceId);
    this.call = new VoiceAgentCall({
      gate: this.gate,
      link: deps.link,
      sessionId: init.sessionId,
      chatId: init.chatId,
      source:
        init.surfaceKind === 'device'
          ? { kind: 'voice-device', deviceId: init.deviceId ?? 'unknown' }
          : {
              kind: 'voice-app',
              surfaceKind: init.surfaceKind as 'web' | 'desktop' | 'mobile',
              sessionId: init.sessionId,
            },
      logger: deps.logger,
      toolbox: deps.toolbox,
      sendAudio: deps.sendAudio,
      ...(init.callReason !== undefined ? { callReason: init.callReason } : {}),
      ...(deps.carry ? { carry: deps.carry } : {}),
      addressWord: init.addressWord,
    });
    this.replies = new ReplyLine(
      () => deps.timeline.beginTurn(this.call.chatId, 'assistant'),
      (cut) => {
        this.call.approval.replyCut({
          finished: !cut.wasCurrent,
          leftMs: cut.audioMs - cut.heardMs,
        });
        this.log('reply cut off', {
          heardMs: Math.round(cut.heardMs),
          audioMs: Math.round(cut.audioMs),
        });
      },
      this.now,
      () => this.call.approval.replyEnded(),
    );
    this.adapter = makeAdapter(this);
    const beat = this.adapter.keepaliveBeat?.bind(this.adapter);
    this.keepalive = new Keepalive(() => beat?.());
    this.failure = new CallFailure({
      sessionId: init.sessionId,
      code: this.adapter.errorCode,
      sendAudio: deps.sendAudio,
      log: (event, fields, level) => this.log(event, fields, level),
      isClosed: () => this.shut,
      carry: () => this.call.carry(),
      stopKeepalive: () => this.keepalive.stop(),
      ...(deps.onFatal ? { onFatal: deps.onFatal } : {}),
      ...(deps.onSessionEnded ? { onSessionEnded: deps.onSessionEnded } : {}),
    });
  }

  get sessionId(): string {
    return this.init.sessionId;
  }

  get closed(): boolean {
    return this.shut;
  }

  /** The call is set up and open: the provider can be spoken to. */
  get live(): boolean {
    return this.ready && !this.shut;
  }

  get awaitingSetup(): boolean {
    return this.setupWaiter !== undefined;
  }

  getMode(): AudioSessionMode {
    return this.mode;
  }

  setMode(next: AudioSessionMode): void {
    if (this.mode === next) return;
    this.mode = next;
    this.log('mode changed', { mode: next });
  }

  getState(): SessionState {
    return this.current;
  }

  getCurrentChatId(): string {
    return this.call.chatId;
  }

  setFocus(chatId: string): void {
    this.call.setChat(chatId);
  }

  stats(): { micFrames: number; micSeconds: number; vadEvents: number; turns: number } {
    return {
      micFrames: this.micFrames,
      micSeconds: Number((this.micSamples / 16000).toFixed(1)),
      vadEvents: this.adapter.vadEvents?.() ?? 0,
      turns: this.turns,
    };
  }

  /** Tell the surface the state, when it changed. */
  setState(next: SessionState): void {
    if (this.current === next) return;
    this.current = next;
    this.adapter.stateChanged?.(next);
    this.deps.sendAudio({ type: 'audio.state', sessionId: this.init.sessionId, state: next });
  }

  /** The surface reports the state itself (a call it runs): kept, not sent back. */
  noteState(next: SessionState): void {
    this.current = next;
  }

  /** One line of the call's log: what happened, how long into the call, and the state around it. */
  log(
    event: string,
    fields: Record<string, unknown> = {},
    level: 'info' | 'warn' | 'error' = 'info',
  ): void {
    this.deps.logger[level](
      {
        sessionId: this.init.sessionId,
        t: this.now() - this.startedAt,
        state: this.current,
        openHandoffs: this.call.openHandoffs(),
        pushes: this.call.pendingPushes(),
        ...fields,
      },
      `${this.adapter.label}: ${event}`,
    );
  }

  // --- opening ------------------------------------------------------------------

  onSessionStart(): void {
    if (this.current !== 'connecting') return;
    void this.adapter.open().catch((err: Error) => {
      // Already ended, or already reported by whoever failed it.
      if (this.shut || this.failure.fatal) return;
      if (err instanceof ProviderLimitError) this.failure.dieLimit(err.limit);
      else this.failure.die(this.adapter.openFailed(err));
    });
  }

  /** The chat as it stands, and the tools the call is given; a chat that cannot be read fails the call. */
  async readChat(): Promise<string> {
    const startContext = await this.call.startContext();
    await this.call.loadTools();
    return startContext;
  }

  /**
   * The instructions the voice is given: the setup's, or the Manager's, who is speaking, the tone,
   * then the chat. Only the owner's carry the chat and the Manager's own prompt.
   */
  instructions(startContext: string, extra: string[] = this.deps.extra ?? []): string {
    const owner = this.gate.role === 'owner';
    const manager = owner ? this.deps.manager : undefined;
    return voiceAgentInstructions({
      instructions: manager
        ? managerHostedInstruction(manager.voicePrompt?.(), manager.managerPrompt?.())
        : this.deps.instructions,
      extra: [...extra, ...this.gate.instruction()],
      ...(this.deps.tone !== undefined ? { tone: this.deps.tone } : {}),
      startContext: owner ? startContext : '',
    });
  }

  /** The tools the voice is given, in the provider's format, plus the Manager's on a Manager call. */
  declareTools(opts: {
    provider: VoiceProvider;
    handoff?: VoiceHandoff;
    lookBack?: boolean;
    switchChat?: boolean;
  }): DeclaredTool[] {
    return this.call
      .tools({
        provider: opts.provider,
        handoff: opts.handoff ?? this.deps.handoff ?? 'auto',
        lookBack: opts.lookBack ?? true,
        switchChat: opts.switchChat ?? true,
        ...(this.deps.manager ? { quick: MANAGER_QUICK_TOOLS } : {}),
      })
      .filter((t) => mayUseTool(this.gate.role, t.name));
  }

  /**
   * Wait for the provider to confirm its setup (`setupDone`, or `setupFailed`). The
   * provider can refuse before the engine reaches its `await` (while the chat is
   * read), so the promise is marked handled here; the engine's await still gets the error.
   */
  awaitSetup(): Promise<void> {
    const configured = new Promise<void>((resolve, reject) => {
      this.setupWaiter = { resolve, reject };
    });
    configured.catch(() => undefined);
    return configured;
  }

  setupDone(): void {
    const w = this.setupWaiter;
    this.setupWaiter = undefined;
    w?.resolve();
  }

  setupFailed(err: Error): void {
    const w = this.setupWaiter;
    this.setupWaiter = undefined;
    w?.reject(err);
  }

  /** The provider is set up: listen, send what the mic caught meanwhile, then open the call to pushes. */
  markReady(): void {
    if (this.adapter.keepaliveBeat) this.keepalive.start();
    this.setState('listening');
    const queued = this.micQueue;
    this.micQueue = [];
    for (const send of queued) void send();
    this.attachCall();
  }

  /** Open the call to pushes: the engine can be spoken to from here. */
  attachCall(): void {
    this.ready = true;
    this.call.attach({
      speakAbout: (text) => this.adapter.speakAbout(text),
      isIdle: () => this.live && this.adapter.isIdle(),
      playbackLeftMs: () => this.replies.leftMs(),
      unspoken: () => this.replies.unspoken(),
      reloadTools: () => this.adapter.reloadTools(),
    });
  }

  // --- the mic ---------------------------------------------------------------------

  async onMicFrame(pcm: Int16Array): Promise<void> {
    if (this.shut || this.failure.fatal) return;
    this.micFrames += 1;
    this.micSamples += pcm.length;
    if (pcm.length === 0) return;
    const send = this.adapter.takeMic(pcm);
    if (send === null) return;
    if (!this.ready) {
      this.micQueue.push(send);
      return;
    }
    await send();
  }

  // --- the reply ---------------------------------------------------------------------

  /** One chunk of the voice's audio, to the surface. */
  playChunk(pcm: Int16Array): void {
    this.whose.began();
    this.replies.spoken().audio(pcm.length);
    if (this.current !== 'speaking') this.setState('speaking');
    this.deps.sendAudio({
      type: 'audio.tts_chunk',
      sessionId: this.init.sessionId,
      samples: pcm.length,
    });
    this.deps.sendBinary!(pcm);
  }

  /** The voice is speaking, or its last reply is still playing: a user speaking now is speaking over it. */
  get replyAudible(): boolean {
    return this.current === 'speaking' || this.replies.playing();
  }

  /** Tell the surface to stop playing the reply and ready itself for the user. */
  announceBargeIn(): void {
    this.deps.sendAudio({
      type: 'audio.barge_in',
      sessionId: this.init.sessionId,
      at: this.now(),
    });
    this.deps.sendAudio({
      type: 'audio.tts_end',
      sessionId: this.init.sessionId,
      bargedIn: true,
    });
  }

  /** The user spoke over the reply: stop it on the surface, and keep in the chat what was heard. */
  bargeIn(): ReplyCut | null {
    this.announceBargeIn();
    const cut = this.replies.cut();
    this.setState('listening');
    return cut;
  }

  interruptReply(): void {
    this.adapter.interruptReply();
  }

  // --- tools -------------------------------------------------------------------------

  /** The voice called a tool: Patch's own, a Manager call's quick tool, or an MCP server's. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    /** What asked for the reply making this call. */
    { spoken, asked }: ReplyFor = {},
  ): Promise<ToolOutcome> {
    if (spoken !== undefined) return this.runTool(name, args, spoken, asked);
    const persons = this.whose.calledTool();
    const outcome = await this.runTool(name, args, persons, asked);
    this.whose.answered(persons);
    return outcome;
  }

  private async runTool(
    name: string,
    args: Record<string, unknown>,
    spoken: Said,
    asked: ReplyFor['asked'],
  ): Promise<ToolOutcome> {
    // Decided here, not by the model: a tool call that arrives anyway never runs.
    const refused = this.gate.refusal(name, asked);
    if (refused !== null) {
      this.log('tool refused for this speaker', { tool: name, args }, 'warn');
      return { result: refused, isError: true };
    }
    // A provider takes what an agent wrote as if the person had said it: only their own words set anything going.
    if (!READING_TOOLS.has(name) && !(typeof spoken === 'boolean' ? spoken : await spoken)) {
      this.log('tool refused: nobody on the call asked for it', { tool: name, args }, 'warn');
      return { result: TOO_SHORT_TO_TELL, isError: true };
    }
    if (name === PASS_TO_AGENT_TOOL_NAME || name === SEND_TO_CHAT_TOOL_NAME) {
      // The provider hears the user itself, and may act on a yes before its words are in.
      if (this.call.approval.open) await this.pendingWords?.settled;
      if (this.wordsUsed) {
        this.log('hand-off refused: the words were a permission answer', { tool: name, args });
        return {
          result:
            "Not passed on: what the user said was their answer to the agent's permission request, and the agent has it.",
          isError: false,
        };
      }
    }
    if (this.call.handles(name))
      return { result: await this.call.runTool(name, args, asked), isError: false };
    const manager = this.deps.manager;
    if (!manager || !MANAGER_QUICK_TOOL_NAMES.has(name)) {
      this.failure.report(
        `the voice called a tool this call does not have: ${name}`,
        'voice_tool_failed',
      );
      return { result: `There is no tool called ${name}.`, isError: true };
    }
    this.log('manager tool', { tool: name, args });
    try {
      const device = this.init.deviceId !== undefined ? { deviceId: this.init.deviceId } : {};
      return { result: await manager.quick(name, args, device), isError: false };
    } catch (err) {
      const reason = (err as Error).message;
      // A chat that cannot be found is the tool working as designed, not a failure to show.
      const refused = err instanceof ChatLookupError;
      if (!refused) this.failure.report(`${name} failed: ${reason}`, 'voice_tool_failed');
      return { result: `That failed: ${reason}`, isError: !refused };
    }
  }

  // --- the user's words ----------------------------------------------------------------

  /**
   * The user is speaking, from an engine whose replies can come before their words.
   * `userSaid` or `wordsLost` follows each time, and says whether there were any.
   */
  userSpeaking(): Said {
    if (!this.pendingWords) {
      let settle!: (said: boolean) => void;
      const settled = new Promise<boolean>((resolve) => (settle = resolve));
      this.pendingWords = { settled, settle, due: 0 };
      this.wordsUsed = false;
    }
    this.pendingWords.due += 1;
    this.whose.heard(this.pendingWords.settled);
    return this.pendingWords.settled;
  }

  get awaitingWords(): boolean {
    return this.pendingWords !== undefined;
  }

  /**
   * The user's words, from every engine; empty when there were none. `finished`: the engine
   * knows no more of the utterance follows. They are written in the chat (`turn`: the message
   * their first words began; `written`: how they read there), and a yes or no to the permission
   * this call asked about answers it. True when they were that and nothing more, and so are not
   * to be answered or passed on.
   */
  userSaid(
    words: string,
    as: { finished: boolean; turn?: VoiceTurnWriter | undefined; written?: string },
  ): boolean {
    // On a direct call the surface is where the words came from.
    if (!this.takesDirect()) {
      this.deps.sendAudio({
        type: 'audio.transcript_final',
        sessionId: this.sessionId,
        text: words,
      });
    }
    if (words === '') as.turn?.finish();
    else {
      this.turns += 1;
      const turn = as.turn ?? this.deps.timeline.beginTurn(this.call.chatId, 'user');
      turn.set(as.written ?? words);
      turn.finish();
      this.wordsUsed = this.call.approval.answer(words, {
        finished: as.finished,
        leftMs: this.replies.leftMs(),
      });
    }
    this.settleWords(words !== '');
    return this.wordsUsed;
  }

  /** What the user said could not be read: whatever it was, it put the question behind them. */
  wordsLost(): void {
    this.call.approval.drop();
    this.settleWords(false);
  }

  /** Words settle it at once; a sound with none does when no other is still waiting for its words. */
  private settleWords(said: boolean): void {
    const pending = this.pendingWords;
    if (!pending || (!said && --pending.due > 0)) return;
    this.pendingWords = undefined;
    pending.settle(said);
  }

  /** The chat stopped for an approval, or one was settled: ask about what is waiting at the next quiet moment. */
  permissionWaiting(): void {
    this.call.flush();
  }

  playClip<T>(play: () => Promise<T>): Promise<T> {
    return this.call.approval.whileClipPlays(play).finally(() => this.permissionWaiting());
  }

  // --- the rest of VoiceSessionLike ----------------------------------------------------

  engineCosting(): EngineCosting {
    return this.adapter.engineCosting();
  }

  unspoken(): string {
    return this.call.unspoken();
  }

  pushMessage(
    text: string,
    opts: { handoffSettled?: boolean; afterHangup?: string } = {},
  ): boolean {
    if (!this.call.mayPush(opts.handoffSettled === true)) return false;
    this.call.push(text, opts);
    return true;
  }

  setLine(up: boolean): void {
    this.call.setLine(up);
  }

  /** Not a note engine: a voice agent call only backs `role: 'voice-call'`. */
  async finalizeNote(): Promise<boolean> {
    return false;
  }

  injectTranscript(text: string): Promise<void> {
    this.whose.heard();
    return this.adapter.injectTranscript(text);
  }

  /** Never through the voice's conversation: there, what an agent wrote would read as the person's words. */
  async speak(text: string): Promise<void> {
    if (this.adapter.speak) return this.adapter.speak(text);
    if (!this.live) return;
    try {
      await this.playClip(() => this.deps.readOut!(text));
    } catch (err) {
      const reason = (err as Error).message;
      this.failure.report(`A line could not be read out: ${reason}`, 'voice_tool_failed');
    }
  }

  takesVideo(): boolean {
    return this.adapter.onVideoFrame !== undefined;
  }

  takesDirect(): boolean {
    return this.adapter.onDirectFrame !== undefined;
  }

  onDirectFrame(frame: DirectSurfaceFrame): void {
    this.adapter.onDirectFrame?.(frame);
  }

  onVideoFrame(frame: AudioVideoFrameEvent): void {
    this.adapter.onVideoFrame?.(frame);
  }

  onVideoState(on: boolean): void {
    this.adapter.onVideoState?.(on);
  }

  async close(reason: string): Promise<void> {
    if (this.shut) return;
    this.shut = true;
    this.log('closing', { reason });
    this.keepalive.stop();
    this.pendingWords?.settle(false);
    this.adapter.settle?.();
    this.replies.flush();
    this.call.close(reason);
    this.setupFailed(new Error('session closed'));
    await this.adapter.close();
  }
}

/** Provider audio (base64 PCM16) as samples. */
export function pcmFromBase64(b64: string): Int16Array {
  const buf = Buffer.from(b64, 'base64');
  const pcm = new Int16Array(buf.byteLength >>> 1);
  new Uint8Array(pcm.buffer).set(buf.subarray(0, pcm.byteLength));
  return pcm;
}
