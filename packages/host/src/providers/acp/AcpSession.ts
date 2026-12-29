// One long-lived ACP agent process for a chat, behind ProviderSession (spec/02 § Chat sessions).
//
// The process runs under the chat's detached runner and is opened once: `initialize`, the chat's session
// (new, or its saved one reopened), the chat's model and mode. ACP has no way to add to a prompt that is
// running, so the session takes nothing mid-work (`takes`): the chat's ledger holds every message that
// arrives meanwhile and hands each over, as its own `session/prompt`, when the one running returns.
//
// ACP cannot rejoin a running prompt from a new process either, so a restarted host reattaches through the
// runner: its logs say what was sent and answered, and `acp.json` (record.ts) what the session is.

import type {
  InitializeResponse,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionNotification,
} from '@agentclientprotocol/sdk';
import { parseAcpModel, type AcpAgentConfig } from '@patch/wire';
import {
  AcpClosedError,
  AcpConnection,
  AcpRpcError,
  RPC_METHOD_NOT_FOUND,
} from '../../acpConnection.js';
import {
  agentCapabilities,
  initializeParams,
  type AcpAgentCapabilities,
  type AcpRegistry,
} from '../../acpRegistry.js';
import { AcpTranslator } from '../../acpTranslate.js';
import type { SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';
import { TurnFailedError } from '../claude/limits.js';
import type { ClaudeOutput } from '../claude/ClaudeSession.js';
import type { LiveSettings, ProviderSession, SessionEvent, SessionMessage } from '../session.js';
import { SessionRunner } from '../sessionRunner.js';
import { answerPermission, CANCELLED, type AcpPermissionMode } from './permission.js';
import { recover, writeRecord, type AcpRecord, type Recovered } from './record.js';

/** An agent that has not answered a `session/cancel` this long is ended. */
const CANCEL_GRACE_MS = 15_000;

/** What the backend knows of the agent a session runs on. */
export interface AcpAgentContext {
  agent: AcpAgentConfig;
  command: string;
  env: Record<string, string | undefined>;
  clientVersion: string;
  mcpServers: unknown[];
  /** The agent's own id for the session this chat continues. */
  priorSessionId: string | undefined;
  registry: Pick<AcpRegistry, 'noteTurn'>;
  /** The chat's id for the agent's session. */
  encodeSessionId(nativeId: string): string;
  /** An agent's failure as the chat understands it: signed out, limited, or the agent's own words. */
  classify(err: unknown, toolsRan: boolean): Error;
  /** The agent finished a prompt on its account. */
  worked(): void;
}

/** A prompt the agent has been sent and has not answered. */
interface Prompt {
  id: number;
  uuid: string;
  translator: AcpTranslator;
  /** A tool of the agent's ran: running the prompt again would repeat it. */
  toolsRan: boolean;
  announced: boolean;
  cancelled: boolean;
}

function modeOf(mode: string | undefined, label: string): AcpPermissionMode {
  const wanted = mode ?? 'default';
  if (wanted === 'auto' || wanted === 'plan')
    throw new Error(
      `${label} runs with default, accept edits or bypass permissions; it has no ${wanted} mode in Patch.`,
    );
  return wanted as AcpPermissionMode;
}

export class AcpSession implements ProviderSession {
  readonly takes = { steer: false, afterTurn: false };
  readonly given: ReadonlySet<string>;
  private handler: (event: SessionEvent) => void = () => undefined;
  private readonly conn: AcpConnection;
  private nativeId = '';
  private record!: AcpRecord;
  private mode: AcpPermissionMode;
  private readonly inflight: Prompt[] = [];
  /** Messages handed over while a prompt runs: only a send-now, which the prompt it cancels makes way for. */
  private readonly waiting: SessionMessage[] = [];
  private readonly asks = new Set<(r: RequestPermissionResponse) => void>();
  private readonly idleWaiters: (() => void)[] = [];
  private cancelTimer: NodeJS.Timeout | undefined;
  private lineEnd = 0;
  private answered = new Set<number | string>();

  private constructor(
    private readonly opts: SdkRunOptions,
    private readonly ctx: AcpAgentContext,
    private readonly runner: SessionRunner,
    recovered: Recovered | undefined,
  ) {
    this.mode = modeOf(opts.permissionMode, ctx.agent.label);
    this.given = recovered?.given ?? new Set();
    this.conn = new AcpConnection(
      (line) => runner.write(line),
      {
        onNotification: (method, params) => this.onUpdate(method, params as SessionNotification),
        onRequest: (method, params) => {
          if (method !== 'session/request_permission')
            throw new AcpRpcError(method, RPC_METHOD_NOT_FOUND, `Patch does not offer ${method}`);
          return this.permission(params as RequestPermissionRequest);
        },
      },
      recovered ? { firstId: recovered.maxRequestId + 1 } : {},
    );
  }

  /** Start the agent, or take over the one a previous host left running. */
  static async start(opts: SdkRunOptions, ctx: AcpAgentContext): Promise<AcpSession> {
    const req = opts.durableTurn;
    if (req === undefined) throw new Error('an ACP chat session needs a durable runner');
    const runner = new SessionRunner(req, 'acp');
    const recovered = req.attach ? recover(runner.dir) : undefined;
    const session = new AcpSession(opts, ctx, runner, recovered);
    if (recovered) session.reattach(recovered);
    else await session.open();
    return session;
  }

  /** The chat's id for the agent's session. */
  get sessionId(): string {
    return this.ctx.encodeSessionId(this.nativeId);
  }

  onEvent(handler: (event: SessionEvent) => void): void {
    this.handler = handler;
  }

  send(message: SessionMessage): void {
    if (this.inflight.length === 0) this.begin(message);
    else if (message.mode === 'now') {
      this.waiting.unshift(message);
      this.cancelRunning();
    } else this.waiting.push(message);
  }

  cancel(uuid: string): Promise<boolean> {
    const at = this.waiting.findIndex((m) => m.uuid === uuid);
    if (at !== -1) this.waiting.splice(at, 1);
    return Promise.resolve(at !== -1);
  }

  interrupt(): Promise<void> {
    this.cancelRunning();
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    this.waiting.length = 0;
    if (this.inflight.length === 0) return;
    const idle = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    this.cancelRunning();
    await idle;
  }

  async settings(live: LiveSettings): Promise<void> {
    if (live.model !== undefined) {
      const parsed = parseAcpModel(live.model);
      if (parsed?.agentId !== this.ctx.agent.id)
        throw new Error(`${this.ctx.agent.label} cannot change to ${live.model}`);
      await this.chooseModel(parsed.modelId);
    }
    if (live.permissionMode !== undefined) {
      this.mode = modeOf(live.permissionMode, this.ctx.agent.label);
      await this.chooseMode();
    }
  }

  outputBytes(): number {
    return this.runner.outputBytes();
  }

  markSettled(): void {
    this.runner.noteSettled();
  }

  close(): void {
    this.runner.close();
  }

  private emit(event: SessionEvent): void {
    this.handler(event);
  }

  // ---- Opening ----------------------------------------------------------------

  private async open(): Promise<void> {
    const { agent, command, env, clientVersion } = this.ctx;
    this.runner.start({ command, args: agent.args, cwd: this.opts.cwd, env }, this.handlers());
    try {
      const init = await this.conn.request<InitializeResponse>(
        'initialize',
        initializeParams(clientVersion),
      );
      if (init.protocolVersion !== 1)
        throw new TurnFailedError(
          `${agent.label} speaks ACP version ${String(init.protocolVersion)}; Patch speaks version 1.`,
          undefined,
        );
      const capabilities = agentCapabilities(init);
      this.ctx.registry.noteTurn(agent.id, {
        capabilities,
        ...(init.agentInfo?.version ? { version: init.agentInfo.version } : {}),
      });
      const session = await this.openSession(capabilities);
      this.record = {
        sessionId: this.nativeId,
        session,
        image: capabilities.image,
        doneThrough: -1,
      };
      await this.chooseModel(parseAcpModel(this.opts.model)!.modelId);
      await this.chooseMode();
      writeRecord(this.runner.dir, this.record);
    } catch (err) {
      const said = this.runner.stderrTail();
      this.runner.close();
      throw err instanceof AcpClosedError
        ? new TurnFailedError(
            `${agent.label} ${err.message}${said === '' ? '' : `: ${said}`}`,
            undefined,
          )
        : this.ctx.classify(err, false);
    }
  }

  /** Start the chat's session, or reopen its saved one. */
  private async openSession(
    capabilities: AcpAgentCapabilities,
  ): Promise<NewSessionResponse & { models?: unknown }> {
    const { priorSessionId, mcpServers, agent } = this.ctx;
    const { cwd } = this.opts;
    if (priorSessionId === undefined) {
      const session = await this.conn.request<NewSessionResponse>('session/new', {
        cwd,
        mcpServers,
      });
      this.nativeId = session.sessionId;
      return session;
    }
    this.nativeId = priorSessionId;
    const reopen = capabilities.resumeSession
      ? 'session/resume'
      : capabilities.loadSession
        ? 'session/load'
        : undefined;
    if (reopen === undefined)
      throw new TurnFailedError(
        `${agent.label} cannot reopen a saved session, so this chat cannot continue with the model's memory. Its history stays readable; start a new chat to carry on.`,
        undefined,
      );
    // A load replays the conversation as updates before it answers; with no prompt running they are dropped, as the record already holds it.
    const session = await this.conn.request<NewSessionResponse | null>(reopen, {
      sessionId: priorSessionId,
      cwd,
      mcpServers,
    });
    return { ...(session ?? {}), sessionId: priorSessionId };
  }

  /** Put the session on the chat's model, if the agent offers a choice. */
  private async chooseModel(modelId: string): Promise<void> {
    if (modelId === 'default') return;
    const { session } = this.record;
    const option = (session.configOptions ?? []).find(
      (o): o is SessionConfigOption & { type: 'select' } =>
        o.category === 'model' && o.type === 'select',
    );
    if (option)
      await this.conn.request('session/set_config_option', {
        sessionId: this.nativeId,
        configId: option.id,
        value: modelId,
      });
    else if (session.models)
      await this.conn.request('session/set_model', { sessionId: this.nativeId, modelId });
    else
      throw new TurnFailedError(
        `${this.ctx.agent.label} offers no choice of model, so it cannot run ${modelId}.`,
        undefined,
      );
  }

  /**
   * Put the session in the agent's own mode for the chat's permission mode, if it has one. Under
   * accept edits it keeps asking, so that Patch sees an edit outside the chat's folder. A session that
   * may be in the mode that asks nothing, as a reopened one is in its last, must be put in the one that asks.
   */
  private async chooseMode(): Promise<void> {
    const { agent, priorSessionId } = this.ctx;
    const { default: asking, bypassPermissions: unasking } = agent.modes ?? {};
    const bypass = this.mode === 'bypassPermissions';
    const wanted = bypass ? unasking : asking;
    const offered = this.record.session.modes?.availableModes.map((m) => m.id);
    const mayNotAsk =
      !bypass && !!unasking && (offered?.includes(unasking) ?? priorSessionId !== undefined);
    if (mayNotAsk && !wanted)
      throw new TurnFailedError(
        `Patch is told of no ${agent.label} mode that asks first, so it runs only with bypass permissions.`,
        undefined,
      );
    if (wanted && (mayNotAsk || offered?.includes(wanted)))
      await this.conn.request('session/set_mode', { sessionId: this.nativeId, modeId: wanted });
  }

  /** The prompt the previous host left unanswered is awaited, and what it had said is not said again. */
  private reattach(recovered: Recovered): void {
    this.nativeId = recovered.record.sessionId;
    this.record = recovered.record;
    this.answered = recovered.answered;
    for (const { id, uuid } of recovered.openPrompts)
      this.track(this.openPrompt(id, uuid), this.conn.await<PromptResponse>(id, 'session/prompt'));
    this.runner.attach(this.handlers());
  }

  private handlers() {
    return {
      line: (line: string, end: number, replayed: boolean) => this.onLine(line, end, replayed),
      gone: (exit: { code: number | null; signal: string | null } | undefined, fault?: string) =>
        this.onGone(exit, fault),
    };
  }

  // ---- Prompts ----------------------------------------------------------------

  private begin(message: SessionMessage): void {
    const prompt = this.openPrompt(this.conn.peekNextId(), message.uuid);
    this.emit({ type: 'busy' });
    // The owner records a message as handed once `send` returns; the agent has started it after that.
    queueMicrotask(() => this.announce(prompt));
    this.track(prompt, this.ask(prompt, message));
  }

  private openPrompt(id: number, uuid: string): Prompt {
    const prompt: Prompt = {
      id,
      uuid,
      translator: new AcpTranslator(`${this.nativeId}:${id}`),
      toolsRan: false,
      announced: false,
      cancelled: false,
    };
    this.inflight.push(prompt);
    return prompt;
  }

  private async ask(prompt: Prompt, message: SessionMessage): Promise<PromptResponse> {
    if (message.images?.length && !this.record.image)
      throw new TurnFailedError(`${this.ctx.agent.label} does not accept images.`, undefined);
    return this.conn.request<PromptResponse>('session/prompt', {
      sessionId: this.nativeId,
      prompt: [
        { type: 'text', text: message.content },
        ...(message.images ?? []).map((i) => ({
          type: 'image',
          mimeType: i.mediaType,
          data: i.data,
        })),
      ],
      _meta: { patchMessage: prompt.uuid },
    });
  }

  private track(prompt: Prompt, answer: Promise<PromptResponse>): void {
    answer.then(
      (result) => this.returned(prompt, result),
      (err: unknown) => this.refused(prompt, err),
    );
  }

  /** The agent began this prompt: told once, before anything it said. */
  private announce(prompt: Prompt): void {
    if (prompt.announced) return;
    prompt.announced = true;
    this.emit({ type: 'started', uuid: prompt.uuid });
    this.output([{ type: 'system', sessionId: this.sessionId }]);
  }

  private say(prompt: Prompt, envelopes: SdkEnvelope[]): void {
    if (envelopes.length === 0) return;
    this.announce(prompt);
    for (const env of envelopes)
      if (env.type === 'tool_use' && env.tool?.name !== 'TodoWrite') prompt.toolsRan = true;
    this.output(envelopes);
  }

  private output(envelopes: SdkEnvelope[]): void {
    this.emit({ type: 'output', output: { envelopes } satisfies ClaudeOutput });
  }

  private returned(prompt: Prompt, result: PromptResponse): void {
    this.settlePrompt(prompt);
    const stop = result.stopReason;
    if (stop === 'max_tokens' || stop === 'max_turn_requests')
      return this.fail(
        prompt,
        new TurnFailedError(
          `${this.ctx.agent.label} stopped the turn: ${
            stop === 'max_tokens'
              ? 'the reply reached its token limit.'
              : 'it reached its limit of model requests for one turn.'
          }`,
          undefined,
        ),
      );
    this.ctx.registry.noteTurn(this.ctx.agent.id, { state: { state: 'ready' } });
    if (stop !== 'cancelled') {
      this.ctx.worked();
      this.say(prompt, [{ type: 'result', sessionId: this.sessionId }]);
    }
    this.complete(prompt);
  }

  private refused(prompt: Prompt, err: unknown): void {
    // The agent going away is reported by its exit.
    if (err instanceof AcpClosedError) return;
    this.settlePrompt(prompt);
    if (prompt.cancelled && err instanceof AcpRpcError) this.complete(prompt);
    else this.fail(prompt, err);
  }

  /** The agent has answered: what it still held is said, and nothing waits on it any longer. */
  private settlePrompt(prompt: Prompt): void {
    clearTimeout(this.cancelTimer);
    this.inflight.splice(this.inflight.indexOf(prompt), 1);
    this.announce(prompt);
    this.say(prompt, prompt.translator.flush());
  }

  private fail(prompt: Prompt, err: unknown): void {
    this.emit({
      type: 'failed',
      failure: { error: this.ctx.classify(err, prompt.toolsRan) },
    });
  }

  private complete(prompt: Prompt): void {
    this.record = { ...this.record, doneThrough: prompt.id };
    writeRecord(this.runner.dir, this.record);
    this.emit({ type: 'completed', uuid: prompt.uuid });
    const next = this.waiting.shift();
    if (next !== undefined) {
      this.begin(next);
      return;
    }
    this.emit({ type: 'idle' });
    for (const w of this.idleWaiters.splice(0)) w();
  }

  /** `session/cancel` for the prompt running, and an end for an agent that does not answer it. */
  private cancelRunning(): void {
    const [prompt] = this.inflight;
    if (prompt === undefined || prompt.cancelled) return;
    prompt.cancelled = true;
    for (const resolve of this.asks) resolve(CANCELLED);
    this.asks.clear();
    this.conn.notify('session/cancel', { sessionId: this.nativeId });
    this.cancelTimer = setTimeout(() => this.runner.close(), CANCEL_GRACE_MS);
    this.cancelTimer.unref();
  }

  private permission(req: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const [prompt] = this.inflight;
    return answerPermission({
      req,
      label: this.ctx.agent.label,
      mode: this.mode,
      cwd: this.opts.cwd,
      patchHomeOnly: this.opts.patchHomeOnly,
      translator: prompt?.translator,
      push: (envelopes) => prompt !== undefined && this.say(prompt, envelopes),
      ask: this.opts.onPermissionRequest,
      open: this.asks,
      allowed: {
        has: (tool) => this.record.allowed?.includes(tool) === true,
        add: (tool) => {
          this.record.allowed = [...(this.record.allowed ?? []), tool];
          writeRecord(this.runner.dir, this.record);
        },
      },
    });
  }

  // ---- What the agent writes ----------------------------------------------------

  private onLine(line: string, end: number, replayed: boolean): void {
    if (replayed && !this.worthReplaying(line, end)) return;
    this.lineEnd = end;
    this.conn.receive(line);
    this.runner.noteConsumed(end);
  }

  /** A line written before this host attached: what the previous host handled is not handled again. */
  private worthReplaying(line: string, end: number): boolean {
    let m: { method?: unknown; id?: number | string | null };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      return true;
    }
    // An answer is what this host awaits; a request is asked again unless it was answered; an update is only new past what was handled.
    if (typeof m.method !== 'string') return true;
    if (m.id !== undefined && m.id !== null) return !this.answered.has(m.id);
    return end > this.runner.handledBefore;
  }

  private onUpdate(method: string, n: SessionNotification): void {
    const [prompt] = this.inflight;
    if (method !== 'session/update' || prompt === undefined || n.sessionId !== this.nativeId)
      return;
    this.say(prompt, prompt.translator.push(n.update, String(this.lineEnd)));
  }

  private onGone(
    exit: { code: number | null; signal: string | null } | undefined,
    fault: string | undefined,
  ): void {
    clearTimeout(this.cancelTimer);
    this.conn.close(fault ?? `exited (${exit?.signal ?? exit?.code ?? 'unknown'})`);
    for (const resolve of this.asks) resolve(CANCELLED);
    this.asks.clear();
    if (fault !== undefined)
      this.emit({
        type: 'failed',
        failure: { error: new Error(fault) },
      });
    for (const w of this.idleWaiters.splice(0)) w();
    this.emit({ type: 'exited', code: exit?.code ?? null, signal: exit?.signal ?? null });
  }
}
