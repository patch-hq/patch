// One long-lived `codex app-server` for a chat, driven over JSON-RPC. The thread
// is started or resumed once, when the process is; from then on a message is
// `turn/steer` while a turn is running and `turn/start` when none is. The
// process runs under a detached runner (`providers/sessionRunner.ts`), so a restarted host
// reattaches instead of starting over.
//
// app-server says what it took in `userMessage` items (they carry the id this
// session gave the message) and when it is done in `turn/completed`; a message
// is started when it says the first and the chat is idle after the second, with
// nothing left to give it.

import { isEndpointModel } from '@patch/wire';
import type {
  LiveSettings,
  ProviderSession,
  SessionEvent,
  SessionMessage,
} from './providers/session.js';
import type { ClaudeOutput } from './providers/claude/ClaudeSession.js';
import { TurnFailedError, type LimitFacts } from './providers/claude/limits.js';
import { trackLiveRun } from './providers/claude/permissions.js';
import { isAccountExhausted } from './accounts/refusal.js';
import type { CodexClient, CodexNotification, RpcObject } from './codexClient.js';
import type { RecoveredCodexProcess } from './codexClient.js';
import type { SessionRunner } from './providers/sessionRunner.js';
import {
  CodexTurnError,
  codexApproval,
  codexItem,
  codexLimitOf,
  codexPassing,
  codexModelName,
  codexThinking,
  codexTurnPermission,
} from './codexTranslate.js';
import { discoverSkills, skillCatalogueText } from './projectSkills.js';
import type { SdkEnvelope, SdkRunOptions } from './sdkBackend.js';

/** A turn app-server is running, or that this session has asked it to start. */
interface Turn {
  /** Unknown until app-server names the turn, in its reply to `turn/start` or in `turn/started`. */
  id: string | undefined;
  /** The messages app-server has taken into this turn. */
  taken: string[];
  toolsStarted: boolean;
  /** Settles when the turn is over, however it ended. */
  ended: Promise<void>;
  end(): void;
}

export interface CodexSessionDeps {
  client: CodexClient;
  durable: SessionRunner | undefined;
  /** What the previous host's runner holds, when `durable` carries it on. */
  recovered: RecoveredCodexProcess | undefined;
  threadId: string;
  chatId: string | undefined;
  cwd: string;
  /** Where the skill catalogue is read from; undefined: the user's own skills only. */
  skillFolder: string | undefined;
  /** What Codex is called for the model the chat runs; absent for the account's default. */
  model: string | undefined;
  /** The JSON Schema every turn's last message must fit. */
  outputSchema: SdkRunOptions['answerSchema'];
  permissionMode: SdkRunOptions['permissionMode'];
  onPermissionRequest: SdkRunOptions['onPermissionRequest'];
  /** End app-server and let go of it. */
  release(): Promise<void>;
  /** A turn found the account out of credit. */
  accountExhausted(message: string, limit: LimitFacts | undefined): void;
}

const text = (value: string): RpcObject => ({ type: 'text', text: value, text_elements: [] });

export class CodexSession implements ProviderSession {
  readonly takes = { steer: true, afterTurn: false };
  readonly given: ReadonlySet<string>;
  readonly sessionId: string;
  private handler: (event: SessionEvent) => void = () => undefined;
  /** Handed over by the chat and not yet being given to app-server; the chat can still withdraw these. */
  private readonly undelivered = new Set<string>();
  /** Messages reach app-server one at a time, in the order they were sent. */
  private chain: Promise<void> = Promise.resolve();
  private delivering = false;
  private turn: Turn | undefined;
  private working = false;
  private stopping = false;
  private failed = false;
  private closing = false;
  private exited = false;
  private idleWaiters: (() => void)[] = [];
  /** What each file change under way would change, by its item: an approval names only the item. */
  private readonly changes = new Map<string, unknown>();
  private model: string | undefined;
  /** What a previous host had handled: replayed output up to here is not said again. */
  private readonly handledUntil: number;
  private readonly answered: ReadonlySet<number | string>;
  private readonly tracked: ReturnType<typeof trackLiveRun> | undefined;
  /** The mode app-server's approvals are answered under: shared with the rest of the host, which can move a plan to another mode. */
  private readonly permission: { mode: NonNullable<SdkRunOptions['permissionMode']> };

  constructor(private readonly deps: CodexSessionDeps) {
    this.sessionId = `codex-${deps.threadId}`;
    this.model = deps.model;
    this.handledUntil = deps.durable?.attaching ? deps.durable.handledBefore : 0;
    this.answered = deps.recovered?.answered ?? new Set();
    this.given = deps.recovered?.given ?? new Set();
    const mode = deps.permissionMode ?? 'default';
    this.tracked = deps.chatId !== undefined ? trackLiveRun(deps.chatId, mode) : undefined;
    this.permission = this.tracked?.live ?? { mode };
  }

  onEvent(handler: (event: SessionEvent) => void): void {
    this.handler = handler;
    this.deps.client.subscribe((message) => this.onMessage(message));
  }

  send(message: SessionMessage): void {
    if (this.exited) throw new Error('Codex is not running');
    this.undelivered.add(message.uuid);
    this.work();
    this.chain = this.chain.then(() => this.deliver(message)).catch(this.failWith);
  }

  /** Only a message not yet being given to app-server can be withdrawn; one it has been asked to take is taken. */
  cancel(uuid: string): Promise<boolean> {
    return Promise.resolve(this.undelivered.delete(uuid));
  }

  async interrupt(): Promise<void> {
    await this.chain;
    if (this.turn !== undefined) await this.interruptTurn(this.turn);
  }

  async stop(): Promise<void> {
    if (!this.working) return;
    this.stopping = true;
    const idle = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    await this.interrupt();
    await idle;
  }

  /** Model and permission mode ride the next `turn/start`; app-server has no process-wide setting for either. */
  settings(live: LiveSettings): Promise<void> {
    if (live.model !== undefined) {
      if (isEndpointModel(live.model))
        return Promise.reject(new Error('A running Codex chat cannot move to a model endpoint'));
      this.model = codexModelName(live.model);
    }
    if (live.permissionMode !== undefined)
      this.permission.mode = live.permissionMode as typeof this.permission.mode;
    return Promise.resolve();
  }

  outputBytes(): number {
    return this.deps.durable?.outputBytes() ?? 0;
  }

  markSettled(): void {
    this.deps.durable?.noteSettled();
  }

  close(): void {
    this.closing = true;
    void this.deps.release();
  }

  // ---- what the chat gives it ----

  private async deliver(message: SessionMessage): Promise<void> {
    if (!this.undelivered.delete(message.uuid) || this.closing || this.failed) return this.settle();
    this.delivering = true;
    try {
      const running = this.turn;
      if (message.mode === 'now' && running !== undefined) {
        await this.interruptTurn(running);
        await running.ended;
      }
      if (await this.steer(message)) return;
      if (this.stopping) this.handler({ type: 'cancelled', uuid: message.uuid });
      else await this.startTurn(message);
    } finally {
      this.delivering = false;
      this.settle();
    }
  }

  /** Whether the message joined the running turn: not when there is none, or when it ended under the steer. */
  private async steer(message: SessionMessage): Promise<boolean> {
    const { turn } = this;
    if (turn === undefined) return false;
    try {
      await this.deps.client.request('turn/steer', {
        threadId: this.deps.threadId,
        expectedTurnId: turn.id,
        clientUserMessageId: message.uuid,
        input: [text(message.content)],
      });
    } catch (error) {
      if (this.turn === turn) throw error;
      return false;
    }
    this.take(message.uuid, turn, false);
    return true;
  }

  private async startTurn(message: SessionMessage): Promise<void> {
    const turn = newTurn();
    this.turn = turn;
    const catalogue = skillCatalogueText(discoverSkills(this.deps.skillFolder));
    const started = await this.deps.client.request('turn/start', {
      threadId: this.deps.threadId,
      clientUserMessageId: message.uuid,
      input: [...(catalogue ? [text(catalogue)] : []), text(message.content)],
      ...(this.model !== undefined ? { model: this.model } : {}),
      ...(this.deps.outputSchema ? { outputSchema: this.deps.outputSchema } : {}),
      ...codexTurnPermission(this.permission.mode),
    });
    turn.id ??= started.turn.id;
  }

  private async interruptTurn(turn: Turn): Promise<void> {
    try {
      await this.deps.client.request('turn/interrupt', {
        threadId: this.deps.threadId,
        turnId: turn.id,
      });
    } catch (error) {
      // The turn ended between the asking and the interrupt reaching it.
      if (this.turn === turn) throw error;
    }
  }

  // ---- what app-server says ----

  private onMessage(m: CodexNotification): void {
    if (m.method === 'patch/processFailed') {
      this.exit();
      return;
    }
    if (m.params.threadId !== this.deps.threadId) return;
    const replayed = m.offset !== undefined && m.offset <= this.handledUntil;
    if (m.id !== undefined) this.onRequest(m, m.id, replayed);
    else this.onNotification(m, replayed);
    if (m.offset !== undefined)
      this.deps.durable?.noteConsumed(m.offset, m.method !== 'item/agentMessage/delta');
  }

  /** `replayed`: a previous host handled this already, so only what must still happen is done. */
  private onNotification(m: CodexNotification, replayed: boolean): void {
    const { params } = m;
    switch (m.method) {
      case 'turn/started':
        this.turn ??= newTurn();
        this.turn.id ??= params.turn.id;
        this.work();
        break;
      case 'item/started':
      case 'item/completed':
        this.onItem(params.item, m.method === 'item/completed', replayed);
        break;
      case 'item/fileChange/patchUpdated':
        this.changes.set(params.itemId, params.changes);
        break;
      case 'item/agentMessage/delta':
        if (!replayed) this.say({ type: 'assistant_delta', content: params.delta });
        break;
      case 'thread/tokenUsage/updated':
        if (!replayed) this.say(tokenUsage(params.tokenUsage));
        break;
      case 'turn/completed':
        this.onTurnCompleted(params.turn, replayed);
        break;
      case 'error':
        if (!params.willRetry && !replayed)
          this.fail(
            new CodexTurnError(
              params.error?.message ?? 'Codex turn failed',
              !this.turn?.toolsStarted,
              codexLimitOf(params.error),
              codexPassing(params.error),
            ),
          );
        break;
    }
  }

  private onItem(item: RpcObject, complete: boolean, replayed: boolean): void {
    if (item.type === 'userMessage') {
      if (!complete && typeof item.clientId === 'string')
        this.take(item.clientId, this.turn, replayed);
      return;
    }
    if (item.type === 'fileChange') {
      if (complete) this.changes.delete(item.id);
      else this.changes.set(item.id, item.changes);
    }
    const envelope = codexItem(item, complete);
    if (envelope?.type === 'tool_use' && this.turn !== undefined) this.turn.toolsStarted = true;
    if (replayed) return;
    const thinking = codexThinking(item, complete);
    if (thinking) this.say(thinking);
    if (envelope) this.say(envelope);
  }

  /** app-server has taken the message into `turn`. */
  private take(uuid: string, turn: Turn | undefined, replayed: boolean): void {
    if (turn === undefined || turn.taken.includes(uuid)) return;
    turn.taken.push(uuid);
    this.handler({ type: 'started', uuid });
    // The first message of a turn is the chat's turn beginning: the session it is on is said as it does.
    if (turn.taken.length === 1 && !replayed)
      this.say({ type: 'system', sessionId: this.sessionId });
    // The turn ended while a steer was on its way: what it took is over with it.
    if (turn !== this.turn) this.handler({ type: 'completed', uuid });
  }

  private onTurnCompleted(done: RpcObject, replayed: boolean): void {
    const ended = this.turn;
    this.turn = undefined;
    ended?.end();
    if (this.failed) return;
    if (done.status === 'failed') {
      if (!replayed)
        this.fail(
          new CodexTurnError(
            done.error?.message ?? 'Codex turn failed',
            !ended?.toolsStarted,
            codexLimitOf(done.error),
            codexPassing(done.error),
          ),
        );
      return;
    }
    if (!replayed) this.say({ type: 'result', sessionId: this.sessionId });
    for (const uuid of ended?.taken ?? []) this.handler({ type: 'completed', uuid });
    this.settle(replayed);
  }

  private onRequest(m: CodexNotification, id: string | number, replayed: boolean): void {
    if (replayed && this.answered.has(id)) return;
    void this.answer(m, id).catch(this.failWith);
  }

  private async answer(m: CodexNotification, id: string | number): Promise<void> {
    const { client, onPermissionRequest } = this.deps;
    if (m.method.endsWith('/requestApproval')) {
      const decision =
        this.permission.mode === 'bypassPermissions'
          ? { approve: true }
          : await onPermissionRequest?.({
              ...codexApproval(m.method, m.params, this.changes.get(m.params.itemId)),
              callId: String(id),
            });
      // Codex takes a yes to its own change and not another in its place.
      const accepted = decision?.approve === true && decision.updatedInput === undefined;
      client.respond(id, { decision: accepted ? 'accept' : 'decline' });
    } else if (m.method === 'item/tool/requestUserInput') {
      const questions = m.params.questions as RpcObject[];
      const result = await onPermissionRequest?.({
        tool: 'AskUserQuestion',
        callId: String(id),
        args: {
          questions: questions.map((q) => ({
            question: q.question,
            header: q.header,
            options: q.options ?? [],
            multiSelect: false,
          })),
        },
      });
      const answers = result?.updatedInput?.answers as Record<string, string> | undefined;
      client.respond(id, {
        answers: Object.fromEntries(
          questions.map((q) => [
            q.id,
            { answers: answers?.[q.question] ? [answers[q.question]] : [] },
          ]),
        ),
      });
    } else client.respond(id, undefined, `Unsupported Codex request: ${m.method}`);
  }

  // ---- state ----

  private work(): void {
    if (this.working) return;
    this.working = true;
    this.handler({ type: 'busy' });
  }

  /** Nothing is running and nothing is left to give app-server: the chat is idle. */
  private settle(replayed = false): void {
    if (this.turn !== undefined || this.delivering || this.undelivered.size > 0) return;
    if (this.closing || this.failed || !this.working) return;
    this.working = false;
    this.stopping = false;
    if (!replayed) this.handler({ type: 'idle' });
    this.wakeIdle();
  }

  private wakeIdle(): void {
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private say(envelope: SdkEnvelope): void {
    this.handler({ type: 'output', output: { envelopes: [envelope] } satisfies ClaudeOutput });
  }

  private readonly failWith = (error: unknown): void => {
    if (!this.closing && !this.exited) this.fail(error);
  };

  /** The chat is told once; what the turn had taken goes with it, and the chat closes the process. */
  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    const failure = error instanceof Error ? error : new Error(String(error));
    if (failure instanceof TurnFailedError && isAccountExhausted(failure.limit))
      this.deps.accountExhausted(failure.message, failure.limit);
    this.turn?.end();
    this.wakeIdle();
    this.handler({ type: 'failed', failure: { error: failure } });
  }

  private exit(): void {
    if (this.exited) return;
    this.exited = true;
    this.tracked?.release();
    this.turn?.end();
    this.wakeIdle();
    const exit = this.deps.durable?.exitOf();
    this.handler({ type: 'exited', code: exit?.code ?? null, signal: exit?.signal ?? null });
  }
}

function newTurn(): Turn {
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  return { id: undefined, taken: [], toolsStarted: false, ended, end };
}

function tokenUsage(usage: RpcObject | undefined): SdkEnvelope {
  const window = usage?.modelContextWindow;
  const input = (usage?.last as RpcObject | undefined)?.inputTokens;
  return {
    type: 'system',
    tokenUsage: {
      ...(typeof window === 'number' ? { contextWindow: window } : {}),
      ...(typeof input === 'number' ? { inputTokens: input } : {}),
    },
  };
}
