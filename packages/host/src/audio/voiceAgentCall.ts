// One voice agent call's link to its chat, shared by every provider (spec/07 §
// The voice agent and the chat's agent, § Keeping voice and text as one
// conversation, § A call stays on its chat).
//
// A provider session (gemini-live.ts, openai-realtime.ts, elevenlabs-agent.ts)
// owns its socket and its audio; this owns everything about the chat:
//
//   - which chat the call is on, and the start context its instructions end
//     with, including the catch-up, which is added to the conversation when
//     the small job writing it finishes (the call never waits for it);
//   - the voice agent's tools that the host answers (pass to agent, check
//     status, look back, switch chat);
//   - the pushes: what the host has for the voice agent to speak about (a
//     hand-off's answer, a chat reply that ends a turn, a chat's reply on a
//     Manager call), held until nobody is talking and sent in the order they
//     arrived.
//
// A provider gives it a {@link VoiceAgentEngine}: how to add text to the
// conversation silently, how to add it and have the voice agent speak, and
// whether the line is quiet. Everything else is the same on every provider.

import {
  providerSchema,
  UnsupportedToolSchema,
  VOICE_PROVIDER_LABEL,
  type VoiceProvider,
} from './toolSchemas.js';
import type { Logger } from 'pino';
import type { AudioEvent } from '@patch/wire/audio';
import type { VoiceTurnSource } from './session.js';
import {
  callOpening,
  catchUpMessage,
  CHAT_STATUS_TOOL_NAME,
  CHECK_STATUS_TOOL_NAME,
  FIND_CHATS_TOOL_NAME,
  LIST_OPEN_CHATS_TOOL_NAME,
  HANDOFF_RECEIVED,
  QUEUED_FOR_CHAT,
  heldForChat,
  SENT_TO_CHAT,
  LOOK_BACK_TOOL_NAME,
  PASS_TO_AGENT_TOOL_NAME,
  SEND_TO_CHAT_TOOL_NAME,
  SWITCH_CHAT_TOOL_NAME,
  END_CALL_TOOL_NAME,
  switchedMessage,
  relayPush,
  type StartContext,
  type VoiceAgentLink,
  type VoiceToolSpec,
  voiceAgentTools,
  refuseUnknownArgs,
  type ToolSchema,
} from './voiceAgent.js';
import { toolGroupOf } from '@patch/wire';
import type { VoiceHandoff } from '@patch/wire/audio';
import { spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { McpVoiceSet, VoiceToolbox } from './voiceTools.js';

/** The `mcp__<server>__` a voice's own tools carry in the chat, so their box reads "Voice". */
const VOICE_SERVER = 'voice';
/** The tool name of the "What it was told" entry. */
export const TOLD_TOOL_NAME = 'what_it_was_told';

/** What a provider session does for its call. */
export interface VoiceAgentEngine {
  /** Add `text` to the voice agent's conversation without asking it to speak. */
  addContext(text: string): void;
  /** Add `text` and have the voice agent speak about it. Only called when {@link isIdle}. */
  speakAbout(text: string): void;
  /** The session is open, nobody is talking, and the voice agent is not mid-reply. */
  isIdle(): boolean;
  /** How long the surface has still to play of what the voice agent has said. */
  playbackLeftMs(): number;
  /**
   * Give the open session the call's tools as they are now (`VoiceAgentCall.tools`).
   * Returns null when the provider took them for the next turn, or why it cannot
   * change tools mid-session (the call bar shows it; the next call has them).
   */
  reloadTools(): string | null;
}

/**
 * What a call holds that outlives its provider session: where it is, the
 * hand-offs still owed and the answers waiting to be spoken. A provider's
 * session limit ends the session, not the call; the next session starts from
 * this (spec/07 § A provider's session limit).
 */
export interface CallCarry {
  chatId: string;
  openHandoffs: number;
  pushes: Push[];
}

export interface VoiceAgentCallOptions {
  link: VoiceAgentLink;
  sessionId: string;
  chatId: string;
  /** Where a hand-off came from, for its tag in the chat. */
  source: VoiceTurnSource;
  logger: Logger;
  sendAudio: (ev: AudioEvent) => void;
  /** The MCP servers' tools and the groups of Patch's own that are off, read for each call. */
  toolbox: VoiceToolbox;
  /** The call answers an agent's ring: why it rang (spec/07 § Agent-initiated voice). */
  callReason?: string;
  /** Set when this session carries on a call whose last provider session reached its limit. */
  carry?: CallCarry;
}

/**
 * The longest a goodbye is waited for before the call is ended anyway: far
 * longer than any spoken goodbye, short enough that a call asked to end does.
 */
export const GOODBYE_MAX_MS = 15_000;

/** A pushed message waiting for a quiet moment. */
export interface Push {
  text: string;
  handoffSettled: boolean;
  queuedAt: number;
}

export class VoiceAgentCall {
  private readonly opts: VoiceAgentCallOptions;
  private chat: string;
  private engine?: VoiceAgentEngine;
  /** The session is set up: context and pushes can be sent. */
  private live = false;
  private closed = false;
  /** The device's line is up. While it is not, nothing is pushed to be spoken. */
  private lineIsUp = true;
  /** Waiting for the line to go quiet after the voice's goodbye (`untilGoodbyeHeard`). */
  private goodbyeWaiter: (() => void) | null = null;
  /** Catch-ups that arrived before the session was set up. */
  private pendingContext: string[] = [];
  private readonly pushes: Push[] = [];
  /** Hand-offs passed on whose answer has not been pushed yet. */
  private open = 0;
  /** The MCP servers' tools this call was given, read when it began. */
  private mcp: McpVoiceSet | undefined;
  /** What the provider was last asked to declare, so a refresh can be told from a no-op. */
  private declared = '';
  /** Patch's own tools' argument schemas, by name, for refusing arguments they do not take. */
  private ownSchemas = new Map<string, ToolSchema>();
  /** The tools last declared to the provider: what `told` lists. */
  private toolList: DeclaredTool[] = [];
  private stopWatching: (() => void) | undefined;

  constructor(opts: VoiceAgentCallOptions) {
    this.opts = opts;
    this.chat = opts.carry?.chatId ?? opts.chatId;
    if (opts.carry) {
      this.open = opts.carry.openHandoffs;
      this.pushes.push(...opts.carry.pushes);
    }
  }

  /** What the next provider session needs to carry this call on (see {@link CallCarry}). */
  carry(): CallCarry {
    return { chatId: this.chat, openHandoffs: this.open, pushes: [...this.pushes] };
  }

  /**
   * Read the MCP servers' tools for this call, once, before the provider declares
   * its tools. A server that cannot be reached is shown on the call bar and its
   * tools are left out.
   */
  async loadTools(): Promise<void> {
    this.mcp = await this.opts.toolbox.open();
    for (const problem of this.mcp.problems) {
      this.opts.sendAudio({
        type: 'audio.error',
        code: 'voice_mcp_unavailable',
        message: problem,
        sessionId: this.opts.sessionId,
      });
    }
  }

  /**
   * Every tool the voice is given, the same on every provider: Patch's own
   * (minus the groups turned off for the voice), the Manager's quick tools when
   * it is a Manager call, then the MCP servers', each with its arguments in the
   * provider's format. An MCP tool the provider cannot take is left out, logged
   * and shown on the call bar, never failing the call. {@link loadTools} has run.
   */
  tools(opts: {
    provider: VoiceProvider;
    handoff: VoiceHandoff;
    lookBack: boolean;
    switchChat: boolean;
    quick?: readonly VoiceToolSpec[];
  }): DeclaredTool[] {
    const mcp = this.mcp;
    if (!mcp) throw new Error('voice call: tools declared before they were loaded');
    this.declared = declarationKey(mcp.specs);
    const off = new Set(this.opts.toolbox.groupsOff());
    const own = [...(opts.quick ?? []), ...voiceAgentTools(opts)].filter((t) => {
      const group = toolGroupOf(t.name);
      return group === undefined || !off.has(group);
    });
    // Patch's own schemas are ours: one that cannot be declared is a bug and fails loudly.
    const declared: DeclaredTool[] = own.map((t) => declare(opts.provider, t));
    this.ownSchemas = new Map(own.map((t) => [t.name, t.schema]));
    this.toolList = declared;
    const leftOut = new Map<string, string[]>();
    for (const t of mcp.specs) {
      try {
        declared.push(declare(opts.provider, t));
      } catch (err) {
        if (!(err instanceof UnsupportedToolSchema)) throw err;
        const from = mcp.resolve(t.name);
        const server = from?.server ?? 'MCP';
        const tool = from?.tool ?? t.name;
        this.opts.logger.warn(
          { server, tool, provider: opts.provider, why: err.message },
          'voice: tool left out, its schema cannot be declared',
        );
        leftOut.set(server, [...(leftOut.get(server) ?? []), tool]);
      }
    }
    for (const [server, names] of leftOut) {
      this.opts.sendAudio({
        type: 'audio.error',
        code: 'voice_mcp_unavailable',
        message: `${server}: ${names.length} tool${names.length === 1 ? '' : 's'} left out on ${VOICE_PROVIDER_LABEL[opts.provider]}: ${names.join(', ')}`,
        sessionId: this.opts.sessionId,
      });
    }
    return declared;
  }

  /**
   * A server's tool list changed: read the servers' tools again and give the
   * provider session the new set. A provider that cannot change tools mid-session
   * says why, shown on the call bar; a failed read is shown too, and the call
   * keeps the tools it has.
   */
  private async refreshTools(server: string): Promise<void> {
    if (this.closed || !this.engine) return;
    const warn = (message: string): void =>
      this.opts.sendAudio({
        type: 'audio.error',
        code: 'voice_mcp_unavailable',
        message,
        sessionId: this.opts.sessionId,
      });
    try {
      const next = await this.opts.toolbox.open();
      if (this.closed || !this.engine) return;
      if (declarationKey(next.specs) === this.declared) return;
      this.mcp = next;
      const why = this.engine.reloadTools();
      if (why !== null) warn(`${server} changed its tools: ${why}`);
    } catch (err) {
      this.opts.logger.error({ server, err: String(err) }, 'voice: tools refresh failed');
      warn(`${server} changed its tools but they could not be read: ${(err as Error).message}`);
    }
  }

  /** The chat the call is on now. */
  get chatId(): string {
    return this.chat;
  }

  /** The call moved (switch chat, or the host retargeting it). */
  setChat(chatId: string): void {
    this.chat = chatId;
  }

  /** Hand-offs passed on and not answered yet. */
  openHandoffs(): number {
    return this.open;
  }

  /** A hand-off went out whose answer will be pushed (pass to agent, or a Manager call's send). */
  handoffOpened(): void {
    this.open += 1;
  }

  /** A hand-off ended with nothing to push (never taken, or its answer stays in another chat). */
  handoffClosed(): void {
    this.open = Math.max(0, this.open - 1);
  }

  /** Pushes not yet sent. */
  pendingPushes(): number {
    return this.pushes.length;
  }

  /**
   * The start context for the instructions, read now; its catch-up is added
   * to the conversation when it is written. Throws when the chat cannot be
   * read: the session fails loudly rather than opening on nothing.
   */
  async startContext(): Promise<string> {
    const context = await this.opts.link.startContext(this.chat);
    this.log('start context', { chars: context.text.length, catchUp: context.catchUp !== null });
    this.followCatchUp(context, this.chat);
    // An agent's call: the reason it rang ends the start context, and is what the voice opens with.
    if (this.opts.callReason === undefined) return context.text;
    return `${context.text}\nThe chat's agent called the user: ${this.opts.callReason.trim()}`;
  }

  /**
   * Write what this provider session was told into the chat, as one collapsed
   * entry after `Call started` (spec/07 § Voice tools in the chat): its
   * instructions (which end with the start context) and the tools it was given.
   * Every engine calls it once its session is configured.
   */
  told(instructions: string): void {
    const tools = this.toolList.map((t) => `- ${t.name}: ${t.description}`).join('\n');
    const done = this.opts.link.recordToolCall(this.chat, {
      server: VOICE_SERVER,
      tool: TOLD_TOOL_NAME,
      args: {},
    });
    done({ result: `Instructions\n${instructions}\n\nTools\n${tools}`, isError: false });
  }

  /** The provider session is set up: from here context and pushes can be sent. */
  attach(engine: VoiceAgentEngine): void {
    this.engine = engine;
    this.live = true;
    // A server that announces a changed tool list reaches the next turn (spec/07 § Voice tools).
    this.stopWatching = this.opts.toolbox.onToolsChanged((server) => {
      void this.refreshTools(server);
    });
    const pending = this.pendingContext;
    this.pendingContext = [];
    for (const text of pending) engine.addContext(text);
    if (this.opts.callReason !== undefined)
      this.pushes.unshift({
        text: callOpening(this.opts.callReason),
        handoffSettled: false,
        queuedAt: Date.now(),
      });
    this.flush();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopWatching?.();
    if (this.pushes.length > 0 || this.open > 0) {
      this.opts.logger.warn(
        { sessionId: this.opts.sessionId, pushes: this.pushes.length, openHandoffs: this.open },
        'voice: call closing with answers not yet spoken; they are in the chat',
      );
    }
  }

  /**
   * Something for the voice agent to speak about. Held until the line is
   * quiet; sent in the order pushes arrived.
   */
  push(text: string, opts: { handoffSettled?: boolean; afterHangup?: string } = {}): void {
    if (this.closed) {
      // The call has ended: an answer it was owed reaches the user another way.
      if (opts.afterHangup !== undefined) {
        this.opts.link.afterHangup({
          chatId: this.chat,
          source: this.opts.source,
          text: opts.afterHangup,
        });
      }
      return;
    }
    this.pushes.push({ text, handoffSettled: opts.handoffSettled === true, queuedAt: Date.now() });
    this.flush();
  }

  /** The device's line went quiet or came back; pushes held meanwhile go out on its return. */
  setLine(up: boolean): void {
    this.lineIsUp = up;
    if (up) this.flush();
  }

  /** Send the oldest push if the line is quiet. Providers call this whenever it may have gone quiet. */
  flush(): void {
    if (this.closed || !this.live || !this.engine || !this.lineIsUp) return;
    if (this.goodbyeWaiter && this.engine.isIdle()) {
      const w = this.goodbyeWaiter;
      this.goodbyeWaiter = null;
      w();
      return;
    }
    const next = this.pushes[0];
    if (!next || !this.engine.isIdle()) return;
    this.pushes.shift();
    if (next.handoffSettled) this.open = Math.max(0, this.open - 1);
    this.log('push spoken', { waitedMs: Date.now() - next.queuedAt, chars: next.text.length });
    this.engine.speakAbout(next.text);
  }

  /** True for the tools this class answers; anything else is the provider's own (Manager tools). */
  handles(name: string): boolean {
    return (
      name === PASS_TO_AGENT_TOOL_NAME ||
      name === CHECK_STATUS_TOOL_NAME ||
      name === LOOK_BACK_TOOL_NAME ||
      name === FIND_CHATS_TOOL_NAME ||
      name === LIST_OPEN_CHATS_TOOL_NAME ||
      name === CHAT_STATUS_TOOL_NAME ||
      name === SEND_TO_CHAT_TOOL_NAME ||
      name === SWITCH_CHAT_TOOL_NAME ||
      name === END_CALL_TOOL_NAME ||
      this.mcp?.resolve(name) !== undefined
    );
  }

  /**
   * Run one of the voice agent's tools and resolve with what it answers. A
   * tool that fails answers with the failure, which is also shown on the call
   * bar; nothing is answered as if it had worked.
   */
  async runTool(name: string, args: Record<string, unknown>): Promise<string> {
    const { link, sessionId } = this.opts;
    this.log('tool', { tool: name, args });
    let done: ((outcome: { result: string; isError: boolean }) => void) | undefined;
    try {
      const schema = this.ownSchemas.get(name);
      if (schema) refuseUnknownArgs(name, schema, args);
      // Every tool the voice runs shows in the chat as a tool box with what it
      // received (spec/07 § Voice tools in the chat). A hand-off has its own row.
      if (name !== PASS_TO_AGENT_TOOL_NAME) {
        const mcp = this.mcp?.resolve(name);
        done = link.recordToolCall(
          this.chat,
          mcp ? { ...mcp, args } : { server: VOICE_SERVER, tool: name, args },
        );
      }
      const result = await this.dispatch(name, args);
      done?.({ result, isError: false });
      return result;
    } catch (err) {
      const reason = (err as Error).message;
      done?.({ result: reason, isError: true });
      this.opts.logger.error({ sessionId, tool: name, err: reason }, 'voice: a tool failed');
      this.opts.sendAudio({
        type: 'audio.error',
        code: 'voice_tool_failed',
        message: `${name} failed: ${reason}`,
        sessionId,
      });
      return name === PASS_TO_AGENT_TOOL_NAME
        ? `Not passed on: ${reason}. Tell the user it was not passed on.`
        : `That failed: ${reason}`;
    }
  }

  private async dispatch(name: string, args: Record<string, unknown>): Promise<string> {
    const arg = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string) : '');
    const { link, sessionId } = this.opts;
    switch (name) {
      case PASS_TO_AGENT_TOOL_NAME: {
        link.passToAgent({
          sessionId,
          chatId: this.chat,
          request: arg('request'),
          source: this.opts.source,
        });
        this.handoffOpened();
        // The device plays the passed to agent sound (spec/07 § Call sounds).
        this.opts.sendAudio({ type: 'audio.passed_to_agent', sessionId });
        return HANDOFF_RECEIVED;
      }
      case CHECK_STATUS_TOOL_NAME:
        return link.checkStatus(sessionId, this.chat);
      case LOOK_BACK_TOOL_NAME:
        return link.lookBack(this.chat, arg('query'));
      case FIND_CHATS_TOOL_NAME:
        return await link.findChats(this.chat, arg('query'));
      case LIST_OPEN_CHATS_TOOL_NAME: {
        const raw = arg('offset').trim();
        const offset = raw === '' ? 0 : Number(raw);
        if (!Number.isInteger(offset) || offset < 0) {
          return `offset must be a whole number from 0, not "${raw}".`;
        }
        const flag = (k: string): boolean | undefined | Error => {
          const v = arg(k).trim().toLowerCase();
          if (v === '') return undefined;
          if (v === 'true' || v === 'false') return v === 'true';
          return new Error(`${k} must be true, false or empty, not "${v}".`);
        };
        const hidden = flag('hidden');
        const jobs = flag('jobs');
        if (hidden instanceof Error) return hidden.message;
        if (jobs instanceof Error) return jobs.message;
        return await link.listOpenChats(this.chat, offset, {
          ...(hidden !== undefined ? { hidden } : {}),
          ...(jobs !== undefined ? { jobs } : {}),
        });
      }
      case CHAT_STATUS_TOOL_NAME:
        return await link.chatStatus(this.chat, arg('chat'));
      case SEND_TO_CHAT_TOOL_NAME: {
        const message = arg('message');
        const sent = await link.sendToChat({
          sessionId,
          chatId: this.chat,
          chat: arg('chat'),
          message,
        });
        if (!sent.ok) return sent.message;
        if (sent.heldFor !== undefined) return heldForChat(sent.name, sent.heldFor);
        this.handoffOpened();
        this.opts.sendAudio({ type: 'audio.passed_to_agent', sessionId });
        this.followChatReply(sent.name, message, sent.reply);
        return sent.queued ? QUEUED_FOR_CHAT : SENT_TO_CHAT;
      }
      case SWITCH_CHAT_TOOL_NAME: {
        const outcome = await link.switchChat(sessionId, this.chat, arg('chat'));
        if (!outcome.ok) return outcome.message;
        this.chat = outcome.chatId;
        this.followCatchUp(outcome.context, outcome.chatId, outcome.name);
        return switchedMessage(outcome.name, outcome.context.text);
      }
      case END_CALL_TOOL_NAME:
        await this.untilGoodbyeHeard();
        link.endCall(sessionId);
        return 'The call has ended.';
      default: {
        const mcp = this.mcp?.resolve(name);
        if (!mcp) throw new Error(`there is no tool called ${name} on this call`);
        return await this.opts.toolbox.call(mcp.server, mcp.tool, args);
      }
    }
  }

  /**
   * The voice says goodbye, then hangs up: wait until its reply has ended (the
   * provider's own end of reply, which every engine reports by calling `flush`)
   * and the surface has played what was sent, which the audio's length says.
   * Bounded, so a provider that never goes quiet cannot hold open a call the
   * voice asked to end: past the bound it ends anyway, and says so.
   */
  private async untilGoodbyeHeard(): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    const deadline = Date.now() + GOODBYE_MAX_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = (ms: number): Promise<'bound'> =>
      new Promise((r) => (timer = setTimeout(() => r('bound'), Math.max(0, ms))));
    const quiet = new Promise<'quiet'>((resolve) => {
      if (engine.isIdle()) resolve('quiet');
      else this.goodbyeWaiter = () => resolve('quiet');
    });
    let outcome = await Promise.race([quiet, bound(GOODBYE_MAX_MS)]);
    clearTimeout(timer);
    this.goodbyeWaiter = null;
    if (outcome === 'quiet') {
      const left = engine.playbackLeftMs();
      if (left > 0) {
        outcome = left > deadline - Date.now() ? 'bound' : 'quiet';
        await bound(Math.min(left, deadline - Date.now()));
      }
    }
    if (outcome === 'bound') {
      this.opts.logger.warn(
        { sessionId: this.opts.sessionId },
        'voice: the goodbye did not finish in time; ending the call anyway',
      );
    }
  }

  /**
   * The reply of a chat the call sent a message to, pushed in like a hand-off's
   * answer. A reply with no text is a pure receipt and is not an answer.
   */
  private followChatReply(name: string, message: string, reply: Promise<string>): void {
    reply.then(
      (text) => {
        if (text.trim() === '') {
          this.handoffClosed();
          return;
        }
        this.push(
          relayPush(
            this.opts.link.relayInstructions().chatReply,
            [
              `Chat: ${name}`,
              `Your message: ${message}`,
              `Replied: ${spokenTime(Date.now(), Date.now(), accountTimeZone())}`,
            ],
            text,
          ),
          { handoffSettled: true, afterHangup: `${name} replied: ${text.trim()}` },
        );
      },
      (err: Error) => {
        this.opts.logger.error(
          { sessionId: this.opts.sessionId, err: err.message },
          'voice: the chat a message was sent to failed to answer',
        );
        this.push(
          relayPush(
            this.opts.link.relayInstructions().failure,
            [
              `Chat: ${name}`,
              `Your message: ${message}`,
              `Failed: ${spokenTime(Date.now(), Date.now(), accountTimeZone())}`,
            ],
            `It failed: ${err.message}`,
          ),
          { handoffSettled: true, afterHangup: `${name} could not answer: ${err.message}` },
        );
      },
    );
  }

  /** Add a start context's catch-up once it is written; show its failure on the call bar. */
  private followCatchUp(context: StartContext, chatId: string, name?: string): void {
    if (context.catchUp === null) return;
    const startedAt = Date.now();
    context.catchUp.then(
      (text) => {
        if (this.closed) return;
        this.log('catch-up written', { chatId, ms: Date.now() - startedAt, chars: text.length });
        const message = catchUpMessage(text, name ?? null);
        if (this.live && this.engine) this.engine.addContext(message);
        else this.pendingContext.push(message);
      },
      (err: Error) => {
        if (this.closed) return;
        this.opts.logger.error(
          { sessionId: this.opts.sessionId, chatId, err: err.message },
          'voice: the catch-up for the call could not be written',
        );
        this.opts.sendAudio({
          type: 'audio.error',
          code: 'catch_up_failed',
          message: `The catch-up on this chat could not be written, so the call has only its last messages: ${err.message}`,
          sessionId: this.opts.sessionId,
        });
      },
    );
  }

  private log(event: string, fields: Record<string, unknown> = {}): void {
    this.opts.logger.info(
      { sessionId: this.opts.sessionId, chatId: this.chat, ...fields },
      `voice: ${event}`,
    );
  }
}

/** A stable identity for a set of declared tools: changes when a name, description or schema does. */
/** One tool as a provider declares it: name, description and arguments already in its format. */
export interface DeclaredTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

function declare(provider: VoiceProvider, t: VoiceToolSpec): DeclaredTool {
  return {
    name: t.name,
    description: t.description,
    parameters: providerSchema(provider, t.schema),
  };
}

function declarationKey(specs: readonly VoiceToolSpec[]): string {
  return JSON.stringify(specs.map((t) => [t.name, t.description, t.schema]));
}
