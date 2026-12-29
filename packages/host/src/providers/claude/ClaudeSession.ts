// One long-lived `claude` process for a chat, driven through the Agent SDK in
// streaming-input mode: messages are written to it as they arrive and it says,
// by `command_lifecycle` and `session_state_changed`, when it starts each and
// when it has worked through them all (it only says so with
// CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS set). The process runs under a durable
// runner, so a restarted host reattaches instead of starting over.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { parseJsonl, pointBefore, transcriptPath } from '../../claudeSessionStore.js';
import { ClaudeRunner } from '../../durableTurn.js';
import { McpSupervisor } from '../../mcpSupervisor.js';
import { skillsReloader } from '../../projectSkills.js';
import { projectFolder } from '../../folderTrust.js';
import { turnKey } from '../../turnControl.js';
import { loadSdk, type SdkEnvelope, type SdkRunOptions } from '../../sdkBackend.js';
import type { LiveSettings, ProviderSession, SessionEvent, SessionMessage } from '../session.js';
import { PushStream } from '../../session/pushStream.js';
import { buildSdkEnv, sdkFlagSettings } from './env.js';
import { createLimitEventMemory, createResultCostDelta, type ProcessExit } from './limits.js';
import { claudeQueryOptions, reloadPlugins, skillsMissingFromInit } from './options.js';
import {
  liveRuns,
  permissionModeMismatch,
  permissionModeMismatchEnvelope,
  returnFromPlanMode,
  type LiveRun,
} from './permissions.js';
import { translateSdkMessage } from './translate.js';

/** Without this claude does not say when it has started a message or finished them all. */
export const SESSION_STATE_ENV = 'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS';

/** What the agent said in one message, ready for the chat layer. */
export interface ClaudeOutput {
  envelopes: SdkEnvelope[];
}

interface CommandLifecycle {
  type: 'command_lifecycle';
  command_uuid: string;
  state: 'queued' | 'started' | 'completed' | 'cancelled';
}

interface SessionStateChanged {
  type: 'system';
  subtype: 'session_state_changed';
  state: 'running' | 'idle' | 'requires_action';
}

/** The SDK's Query has this control request; its type declarations do not yet list it. */
type CancellableQuery = Query & { cancelAsyncMessage(uuid: string): Promise<boolean> };

type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

function userMessage(m: SessionMessage): SDKUserMessage {
  const images = (m.images ?? []).map((i) => ({
    type: 'image' as const,
    source: { type: 'base64' as const, media_type: i.mediaType as ImageMediaType, data: i.data },
  }));
  return {
    type: 'user',
    message: {
      role: 'user',
      content: images.length === 0 ? m.content : [...images, { type: 'text', text: m.content }],
    },
    parent_tool_use_id: null,
    uuid: m.uuid as SDKUserMessage['uuid'],
    ...(m.mode === 'now' ? { priority: 'now' as const } : {}),
    ...(m.mode === 'afterTurn' ? { priority: 'later' as const } : {}),
  };
}

/** The run with its session reopened from before the copies it is to leave out. */
async function reopened(
  opts: SdkRunOptions,
): Promise<{ opts: SdkRunOptions; resumeAt?: string | undefined }> {
  const { leaveOut, resumeSessionId, configDir } = opts;
  if (leaveOut === undefined || resumeSessionId === undefined || configDir === undefined)
    return { opts };
  const path = transcriptPath(configDir, opts.cwd, resumeSessionId);
  if (!existsSync(path)) return { opts };
  const point = pointBefore(parseJsonl(await readFile(path, 'utf8')), leaveOut);
  // Nothing came before, and claude cannot reopen a session at nothing: the conversation starts over.
  if (point === null)
    return { opts: { ...opts, resumeSessionId: undefined, newSessionId: randomUUID() } };
  return { opts, resumeAt: point };
}

export class ClaudeSession implements ProviderSession {
  readonly takes = { steer: true, afterTurn: true };
  readonly given: ReadonlySet<string>;
  readonly sessionId: string | undefined;
  private handler: (event: SessionEvent) => void = () => undefined;
  private readonly input = new PushStream<SDKUserMessage>();
  private readonly toolNames = new Map<string, string>();
  private readonly limitEvents = createLimitEventMemory();
  private readonly costDelta = createResultCostDelta();
  private idleWaiters: (() => void)[] = [];
  private claudeExit: ProcessExit | undefined;
  /** An interrupt was asked for and the turn it ends has not yet reported. */
  private interrupted = false;

  private constructor(
    private readonly opts: SdkRunOptions,
    private readonly durable: ClaudeRunner,
    private readonly live: LiveRun,
    private readonly sup: McpSupervisor | undefined,
    private q: CancellableQuery | undefined = undefined,
  ) {
    this.given = durable.said?.given ?? new Set();
    this.sessionId = opts.newSessionId;
  }

  /** Start claude, or reattach to the one a previous host left running when `opts.durableTurn.attach` is set. */
  static async start(asked: SdkRunOptions): Promise<ClaudeSession> {
    if (asked.durableTurn === undefined) throw new Error('a chat session needs a durable runner');
    const { opts, resumeAt } = await reopened(asked);
    const { query } = await loadSdk();
    const built = buildSdkEnv(opts);
    const settings = sdkFlagSettings(opts);
    const durable = new ClaudeRunner(asked.durableTurn);
    const sup =
      built.mcpServers === undefined
        ? undefined
        : new McpSupervisor({ folderHeld: opts.folderHeld });
    const live: LiveRun = { mode: opts.permissionMode ?? 'auto' };
    const session = new ClaudeSession(opts, durable, live, sup);
    const reloadSkills = skillsReloader(projectFolder(opts), () =>
      reloadPlugins(opts, session.query),
    );
    const options = await claudeQueryOptions(opts, {
      built: { ...built, env: { ...built.env, [SESSION_STATE_ENV]: '1' } },
      settings,
      live,
      resumeAt,
      durable,
      sup,
      onExit: (exit) => {
        session.claudeExit = exit;
      },
      reloadSkills,
    });
    session.q = query({ prompt: session.input, options }) as CancellableQuery;
    live.query = session.q;
    sup?.bind(session.q);
    if (opts.chatId !== undefined) liveRuns.set(turnKey(opts.chatId, opts.track), live);
    void session.pump();
    return session;
  }

  private get query(): CancellableQuery {
    if (this.q === undefined) throw new Error('claude session used before it started');
    return this.q;
  }

  onEvent(handler: (event: SessionEvent) => void): void {
    this.handler = handler;
  }

  send(message: SessionMessage): void {
    this.input.push(userMessage(message));
    // `priority: now` queues ahead but does not interrupt a running tool; interrupting keeps what is queued.
    if (message.mode === 'now') this.interrupt();
  }

  /** The turn running now ends in an error result of claude's own making; it is not a failure. */
  interrupt(): Promise<void> {
    this.interrupted = true;
    return this.query.interrupt();
  }

  cancel(uuid: string): Promise<boolean> {
    return this.query.cancelAsyncMessage(uuid);
  }

  async stop(): Promise<void> {
    const idle = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    await this.interrupt();
    await idle;
  }

  async settings(live: LiveSettings): Promise<void> {
    // Both are written before the message that follows them, so its turn starts with both.
    const told: Promise<void>[] = [];
    if (live.model !== undefined) told.push(this.query.setModel(live.model));
    if (live.permissionMode !== undefined) {
      this.live.mode = live.permissionMode as LiveRun['mode'];
      told.push(this.query.setPermissionMode(this.live.mode));
    }
    await Promise.all(told);
  }

  outputBytes(): number {
    return this.durable.outputBytes();
  }

  /** Everything said so far has been handled by the chat; a restarted host need not read it again. */
  markSettled(): void {
    this.durable.noteSettled();
  }

  close(): void {
    this.input.end();
    this.query.close();
  }

  private emit(event: SessionEvent): void {
    this.handler(event);
  }

  private async pump(): Promise<void> {
    try {
      for await (const msg of this.query) this.onMessage(msg);
    } catch (err) {
      this.emit({
        type: 'failed',
        failure: { error: err instanceof Error ? err : new Error(String(err)) },
      });
    } finally {
      this.sup?.stop();
      const key =
        this.opts.chatId === undefined ? undefined : turnKey(this.opts.chatId, this.opts.track);
      if (key !== undefined && liveRuns.get(key) === this.live) {
        liveRuns.delete(key);
      }
      for (const w of this.idleWaiters.splice(0)) w();
      const exit = this.durable.exitOf() ?? this.claudeExit;
      const detail = this.durable.stderrTail();
      this.durable.release();
      // The chat starts its next process only on this, so the runner and its directory must be gone first.
      await this.durable.untilGone();
      this.emit({
        type: 'exited',
        code: exit?.code ?? null,
        signal: exit?.signal ?? null,
        ...(detail === '' ? {} : { detail }),
      });
    }
  }

  private onMessage(msg: unknown): void {
    const m = msg as { type?: unknown; subtype?: unknown };
    const plan = this.durable.plan(msg);
    this.limitEvents.note(msg);
    if (m.type === 'command_lifecycle') {
      this.onLifecycle(msg as CommandLifecycle);
    } else if (m.type === 'system' && m.subtype === 'session_state_changed') {
      // A state the previous host already acted on is not acted on twice; lifecycle is safe to repeat.
      if (plan.skip !== -1) this.onState(msg as SessionStateChanged);
    } else {
      this.onOutput(msg, plan);
    }
    if (plan.offset !== undefined)
      this.durable.noteConsumed(plan.offset, m.type !== 'stream_event');
  }

  private onLifecycle(msg: CommandLifecycle): void {
    if (msg.state === 'started') {
      this.interrupted = false;
      this.emit({ type: 'started', uuid: msg.command_uuid });
    } else if (msg.state === 'completed') this.emit({ type: 'completed', uuid: msg.command_uuid });
    else if (msg.state === 'cancelled') this.emit({ type: 'cancelled', uuid: msg.command_uuid });
  }

  private onState(msg: SessionStateChanged): void {
    if (msg.state === 'running') this.emit({ type: 'busy' });
    else if (msg.state === 'requires_action') this.emit({ type: 'requiresAction' });
    else {
      this.emit({ type: 'idle' });
      for (const w of this.idleWaiters.splice(0)) w();
    }
  }

  private onOutput(msg: unknown, plan: { skip: number }): void {
    const envelopes = translateSdkMessage(msg, this.toolNames);
    // Read even on a replayed message the previous host handled, so a later result counts only what it added.
    const cost = this.costDelta(msg);
    if (plan.skip === -1) return;
    if (cost !== undefined) this.opts.onResultCost?.(cost);
    if (skillsMissingFromInit(msg, projectFolder(this.opts)).length > 0)
      void reloadPlugins(this.opts, this.query);
    const mismatch = permissionModeMismatch(msg, this.live.mode);
    if (mismatch !== undefined)
      envelopes.unshift(permissionModeMismatchEnvelope(this.live.mode, mismatch));
    try {
      this.limitEvents.assertNotAnError(msg);
    } catch (error) {
      if (this.interrupted) return;
      this.emit({ type: 'failed', failure: { error: error as Error } });
      return;
    }
    this.emit({ type: 'output', output: { envelopes } satisfies ClaudeOutput });
    void returnFromPlanMode(this.query, envelopes, this.live.mode);
  }
}
