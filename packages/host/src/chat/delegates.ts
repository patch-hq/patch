import { randomUUID } from 'node:crypto';
import type { ChatDelegateUpdateEvent } from '@patch/wire';
import { formatAgentReturn, spokenTime } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { SendInputOptions, SpawnChatOptions } from '../sendOptions.js';
import type { ChatState, ChatSubagentInfo } from '../chatState.js';
import { lastAssistantMessage } from '../chatState.js';
import type { OwedTurns } from '../owedTurn.js';
import { ChatNotFoundError } from './errors.js';
import type { ChatHostCore } from './hostCore.js';
import { KeyedTimers } from './keyedTimers.js';

/** `patch_delegate`'s live/settled state (spec/06 § Cross-chat tools). */
export type DelegateStatus = 'running' | 'awaiting-permission' | 'done' | 'failed' | 'stopped';

/** What a waited-on subagent settled as (`patch_delegate` `wait: true`). */
export interface DelegateResult {
  status: 'done' | 'failed' | 'stopped';
  reply: string;
  /** The account the subagent's last turn ran on (label); absent when it ran on none. */
  account?: string;
}

/** One row of `patch_delegate_list` / the parent's tool-row live state. */
export interface DelegateSummary {
  id: string;
  label: string;
  status: DelegateStatus;
  /** The user paused it (status stays `running`). */
  paused?: boolean;
  createdAt: number;
  finishedAt: number | null;
}

/**
 * Tools a `patch_delegate` subagent never gets, on top of whatever the user
 * has switched off for the chat (spec/02 § Native subagent dispatch —
 * "talking to the user is the parent's job"). Fully-qualified MCP ids, same
 * form as the user's own Tools-panel toggle (`toolsCatalog.ts`'s
 * `patchToolId`) — this is the one place the host itself needs that
 * prefix, so it is inlined rather than importing the web package for it.
 */
const DISALLOWED_PATCH_TOOLS = [
  'mcp__patch__patch_notify',
  'mcp__patch__patch_surface',
  'mcp__patch__patch_call',
  'mcp__patch__patch_end_call',
  'mcp__patch__patch_speak',
  'mcp__patch__patch_ask_human',
  'mcp__patch__patch_artifact',
  'mcp__patch__patch_pad_create',
  'mcp__patch__patch_pad_update',
  'mcp__patch__patch_pad_reply',
  'mcp__patch__patch_pad_list',
  'mcp__patch__patch_pad_collect',
  // Only a chat the user is in starts agents: nesting is invisible to them.
  'mcp__patch__patch_agent',
  'mcp__patch__patch_spawn',
  // A subagent's final reply IS its report: the host hands it to the parent.
  // Offering a way to "send it to the parent" (refused: there is no side
  // branch, and the parent is not addressable) let the child swap the report
  // for a note about the failure.
  'mcp__patch__patch_send_back',
  'mcp__patch__patch_send_to',
];

/** Appended to a `patch_agent` child's system prompt: its final reply already reaches the parent. */
export const SUBAGENT_REPLY_INSTRUCTION =
  'Your final reply is delivered to the chat that started you automatically.';

export interface DelegateIntervals {
  orphanSweepMs: number;
  idleNoticeMs: number;
  activityRefreshMs: number;
}

export interface DelegatesHost extends ChatHostCore {
  readonly owed: OwedTurns;
  readonly intervals: DelegateIntervals;
  generateChatId(): string;
  agentDefaultModel(): string | undefined;
  /** A short label from a prompt, or null when it has no words. */
  snippet(prompt: string): string | null;
  spawnChat(req: SpawnChatOptions): Promise<string>;
  emitSpawned(chatId: string, parentChatId: string): void;
  sendInput(req: SendInputOptions): Promise<unknown>;
  stopChat(chatId: string): Promise<void>;
  /** The chat in memory, loading it from disk when it is not. */
  ensureLoaded(chatId: string): boolean;
  wasUserEnded(chatId: string): boolean;
  /** A turn is running or queued for the chat. */
  hasRun(chatId: string): boolean;
  hasScheduledWork(chatId: string): boolean;
  /** An SDK-error retry is armed for the chat. */
  retryArmed(chatId: string): boolean;
  /** The turn engine has a turn running for the chat. */
  turnRunning(chatId: string): boolean;
  /** Label of the account the chat's last turn ran on. */
  accountOf(chatId: string): string | undefined;
}

/**
 * Durable subagents (spec/06 § Cross-chat tools — patch_delegate). A subagent is
 * an ordinary chat carrying `subagent`, which is the one record of its outcome
 * and pause; this module owns everything else: who is waiting on a result, when
 * it was last heard from, and the sweeps that keep a parent from waiting for ever.
 */
export class Delegates {
  /** Subagent id → resolvers of callers blocked on it (`wait: true`). A restart drops them, and the delivery path takes over. */
  private readonly waiters = new Map<string, Array<(r: DelegateResult) => void>>();
  /** Host epoch ms of the last event each subagent produced. */
  private readonly lastActivity = new Map<string, number>();
  /** The last-activity value most recently sent to surfaces. */
  private readonly activitySent = new Map<string, number>();
  /** Subagents parked on a usage limit. */
  private readonly onCredit = new Set<string>();
  /** Unsettled subagents seen with no turn running on the previous sweep. */
  private readonly orphanSeen = new Set<string>();
  private orphanSweepLastAt: number | null = null;
  /** When an idle subagent was first seen waiting only on pending background work. */
  private readonly idlePendingSince = new Map<string, number>();
  private readonly idleNoticed = new Set<string>();
  private readonly sweeps = new KeyedTimers<'orphan' | 'activity'>();

  constructor(private readonly host: DelegatesHost) {
    this.sweeps.every('activity', host.intervals.activityRefreshMs, () => this.refreshActivity());
    this.sweeps.every('orphan', host.intervals.orphanSweepMs, () => this.sweepOrphans());
  }

  dispose(): void {
    this.sweeps.dispose();
  }

  isDelegate(chatId: string): boolean {
    return this.host.chatState.get(chatId)?.subagent !== undefined;
  }

  /** `chatId`'s parent when it is a subagent, without loading the chat. */
  parentOf(chatId: string): string | undefined {
    return (
      this.host.chatState.loaded(chatId)?.subagent ?? this.host.metaStore.read(chatId)?.subagent
    )?.parentChatId;
  }

  /** Every subagent on this host, loaded or not. */
  ids(): string[] {
    return this.host.metaStore
      .list()
      .filter((m) => m.subagent !== undefined)
      .map((m) => m.chatId);
  }

  /** A child that is unsettled and not paused by the user: nobody is watching it. */
  isUnattended(chatId: string): boolean {
    const sub =
      this.host.chatState.get(chatId)?.subagent ?? this.host.metaStore.read(chatId)?.subagent;
    return sub !== undefined && sub.outcome === undefined && !sub.userPaused;
  }

  /** The parent's subagents that have not finished, from memory (this runs on every state event). */
  running(parentChatId: string): Array<{ chatId: string; label: string }> {
    return this.host.chatState
      .list()
      .filter((s) => s.subagent?.parentChatId === parentChatId && s.subagent.outcome === undefined)
      .map((s) => ({ chatId: s.chatId, label: s.subagent!.label }));
  }

  /** Every subagent the parent has created, newest first. */
  list(parentChatId: string): DelegateSummary[] {
    const { owed } = this.host;
    return this.host.chatState
      .list()
      .filter((s) => s.subagent?.parentChatId === parentChatId)
      .map((s): DelegateSummary => {
        const sub = s.subagent!;
        // Ended without ever settling (its folder vanished, so the turn never
        // started): an errored chat that is not retrying or parked is over.
        const stranded =
          sub.outcome === undefined &&
          !this.host.turnRunning(s.chatId) &&
          !owed.parkedOnCredit(s.chatId) &&
          s.activity === 'errored' &&
          !owed.retrying(s.chatId);
        const status: DelegateStatus =
          sub.outcome ??
          (stranded
            ? 'failed'
            : s.activity === 'awaiting-permission'
              ? 'awaiting-permission'
              : 'running');
        return {
          id: s.chatId,
          label: sub.label,
          status,
          ...(sub.userPaused && sub.outcome === undefined ? { paused: true } : {}),
          createdAt: s.createdAt,
          finishedAt: sub.finishedAt ?? null,
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async create(opts: {
    parentChatId: string;
    prompt: string;
    /** Short name for the agent; shown on its rows and its return. Defaults to a snippet of the prompt. */
    title?: string;
    model?: string;
    folder?: string;
    /** A stored account id to lock the subagent to. Absent: it follows the parent's lock, or automatic routing. */
    preferredAccountId?: string;
    /** Tools withheld from this subagent (SDK tool names or `mcp__…` ids). */
    disallowedTools?: string[];
    /** The caller blocks for the result: `result` resolves when the subagent settles and the host does not also deliver it as a `[from]` turn. */
    wait?: boolean;
  }): Promise<{ id: string; label: string; result?: Promise<DelegateResult> }> {
    const parent = this.host.chatState.get(opts.parentChatId);
    if (!parent) throw new ChatNotFoundError(opts.parentChatId);
    const label = opts.title?.trim() || (this.host.snippet(opts.prompt) ?? 'subagent');
    // Allocated here so the waiter is registered before the first turn can settle.
    const chatId = this.host.generateChatId();
    const result = opts.wait ? this.wait(chatId) : undefined;
    const model = opts.model ?? this.host.agentDefaultModel() ?? parent.model;
    const preferredAccountId = opts.preferredAccountId ?? parent.preferredAccountId;
    try {
      await this.host.spawnChat({
        chatId,
        folder: opts.folder ?? parent.folder,
        ...(model !== undefined ? { model } : {}),
        permissionMode: parent.permissionMode,
        ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
        prompt: opts.prompt,
        subagent: {
          parentChatId: opts.parentChatId,
          label,
          ...(opts.disallowedTools?.length ? { disallowedTools: opts.disallowedTools } : {}),
        },
      });
    } catch (err) {
      this.waiters.delete(chatId);
      throw err;
    }
    // Announced now so the parent's agent row appears while it works (a waited call has no ack).
    this.announce(chatId, 'running');
    this.host.emitState(opts.parentChatId);
    return { id: chatId, label, ...(result ? { result } : {}) };
  }

  /** A follow-up to one of the caller's subagents; a settled one is re-armed and keeps its context. */
  async send(opts: {
    parentChatId: string;
    id: string;
    message: string;
    wait?: boolean;
  }): Promise<{ id: string; result?: Promise<DelegateResult> }> {
    if (!this.own(opts.parentChatId, opts.id)) {
      throw new Error(`${opts.id} is not a subagent of this chat`);
    }
    const result = opts.wait ? this.wait(opts.id) : undefined;
    this.rearm(opts.id);
    try {
      await this.host.sendInput({
        chatId: opts.id,
        message: opts.message,
        localId: randomUUID(),
        origin: 'machine',
      });
    } catch (err) {
      this.waiters.delete(opts.id);
      throw err;
    }
    return { id: opts.id, ...(result ? { result } : {}) };
  }

  /** The blocked caller's connection closed: the result goes to the parent as a `[from]` turn instead of a dead socket. */
  abandonWait(id: string): void {
    this.waiters.delete(id);
  }

  /** Stop `id` if it is an unfinished subagent of `parentChatId`; false for anything else. */
  async stop(parentChatId: string, id: string): Promise<boolean> {
    const sub = this.own(parentChatId, id);
    if (!sub || sub.outcome !== undefined) return false;
    await this.host.stopChat(id);
    this.finish(id, 'stopped');
    return true;
  }

  /** Stop every unfinished subagent of the parent, and theirs: stopping or archiving a parent stops its children. */
  async stopAllOf(parentChatId: string): Promise<void> {
    const children = this.host.metaStore
      .list()
      .filter((m) => m.subagent?.parentChatId === parentChatId && m.subagent.outcome === undefined);
    await Promise.all(
      children.map(async (meta) => {
        if (!this.host.chatState.has(meta.chatId)) this.host.chatState.hydrate([meta]);
        await this.host.stopChat(meta.chatId);
        this.finish(meta.chatId, 'stopped');
      }),
    );
  }

  /** The user pauses a running subagent: its turn is interrupted but not settled, and it keeps its context. */
  async pause(parentChatId: string, id: string): Promise<boolean> {
    const sub = this.own(parentChatId, id);
    if (!sub || sub.outcome !== undefined) return false;
    if (sub.userPaused) return true;
    this.patch(id, ({ userPaused: _u, ...rest }) => ({ ...rest, userPaused: true }));
    await this.host.stopChat(id);
    this.announce(id, 'running');
    return true;
  }

  async resume(parentChatId: string, id: string): Promise<boolean> {
    const sub = this.own(parentChatId, id);
    if (!sub || sub.outcome !== undefined || !sub.userPaused) return false;
    // Not awaited: the call settles with the turn it starts, the agent's whole next run.
    void this.host
      .sendInput({
        chatId: id,
        message: 'You were paused. Carry on from where you stopped.',
        localId: randomUUID(),
        origin: 'machine',
      })
      .catch((err: unknown) =>
        this.host.events.backgroundFailure(id, 'patch_delegate: resume failed', err),
      );
    return true;
  }

  /** The subagent becomes an ordinary chat of its own, with its whole context and any run in flight. */
  spinOff(parentChatId: string, id: string): string | undefined {
    const sub = this.own(parentChatId, id);
    const state = this.host.chatState.get(id);
    if (!sub || !state) return undefined;
    const { label } = sub;
    this.host.metaStore.update(id, (m) => {
      const { subagent: _s, ...rest } = m;
      return {
        ...rest,
        spawnedByChatId: parentChatId,
        name: m.name ?? label,
        updatedAt: this.host.now(),
      };
    });
    delete state.subagent;
    state.spawnedByChatId = parentChatId;
    state.name = state.name ?? label;
    this.onCredit.delete(id);
    this.settleWaiters(id, {
      status: 'stopped',
      reply: 'The user spun this agent off into its own chat.',
    });
    this.host.emitSpawned(id, parentChatId);
    this.host.emitState(id);
    this.emit(parentChatId, id, label, 'stopped', { spunOffChatId: id });
    this.host.emitState(parentChatId);
    return id;
  }

  /** A settled subagent that runs another turn, whoever woke it, is running again: its next settle must report. */
  rearm(chatId: string): void {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (sub?.outcome === undefined) return;
    const runStartedAt = this.host.now();
    this.patch(chatId, ({ outcome: _o, finishedAt: _f, ...rest }) => ({
      ...rest,
      runStartedAt,
      followUp: true,
    }));
    this.announce(chatId, 'running');
  }

  /** A turn is starting: a paused or credit-parked subagent is running again. */
  onTurnStarting(chatId: string): void {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (!sub) return;
    if (sub.userPaused) this.patch(chatId, ({ userPaused: _u, ...rest }) => rest);
    if (sub.userPaused || this.onCredit.has(chatId)) this.announce(chatId, 'running');
  }

  /** The chat's disabled tools, widened for a subagent: talking to the user is its parent's job. */
  disabledTools(chatId: string, base: string[] | undefined): string[] | undefined {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (!sub) return base;
    return [...(base ?? []), ...(sub.disallowedTools ?? []), ...DISALLOWED_PATCH_TOOLS];
  }

  /** What a subagent's system prompt adds: its final reply already reaches the parent. */
  replyInstruction(chatId: string): string | undefined {
    return this.host.metaStore.read(chatId)?.subagent ? SUBAGENT_REPLY_INSTRUCTION : undefined;
  }

  noteActivity(chatId: string): void {
    this.lastActivity.set(chatId, this.host.now());
  }

  /** A subagent's retry ladder started: tell its parent it is not dead. */
  onRetryScheduled(chatId: string, errMsg: string): void {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (!sub) return;
    this.deliver(
      sub.parentChatId,
      formatAgentReturn(
        sub.label,
        chatId,
        `INTERRUPTED, RESTARTING AUTOMATICALLY — the agent's process died (${errMsg.slice(0, 200)}). It is not finished and will be resumed on its own; no action needed.`,
      ),
    );
  }

  /**
   * The end of every turn a subagent runs. A user's stop wins over the activity
   * read: a stop lands the chat `idle` too, and a subagent the parent just
   * stopped would otherwise be delivered as a normal success.
   */
  onTurnSettled(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    const sub = state?.subagent;
    if (!state || !sub || sub.outcome !== undefined) return;
    const { owed } = this.host;
    if (sub.userPaused) {
      // The stop that ended this turn is not a settle: it stays alive and unreported.
      this.announce(chatId, 'running');
    } else if (this.host.wasUserEnded(chatId)) {
      this.finish(chatId, 'stopped');
    } else if (state.activity === 'idle') {
      // A turn that ends with its own watch or wake pending is a progress note,
      // not the result; settling would hand the parent the note as the report.
      if (this.host.hasScheduledWork(chatId)) this.announce(chatId, 'running');
      else this.finish(chatId, 'done');
    } else if (state.activity === 'errored' && !owed.retrying(chatId)) {
      // Out of credit is a state, not an error: the chat settles later.
      if (owed.parkedOnCredit(chatId)) this.announceOutOfCredit(chatId, sub);
      else this.finish(chatId, 'failed');
    }
  }

  private wait(id: string): Promise<DelegateResult> {
    return new Promise<DelegateResult>((resolve) => {
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]);
    });
  }

  private settleWaiters(id: string, result: DelegateResult): boolean {
    const waiters = this.waiters.get(id);
    this.waiters.delete(id);
    for (const w of waiters ?? []) w(result);
    return waiters !== undefined && waiters.length > 0;
  }

  /** The parent's own subagent `id`, loaded into memory; undefined for anything else. */
  private own(parentChatId: string, id: string): ChatSubagentInfo | undefined {
    const meta = this.host.metaStore.read(id);
    if (meta?.subagent?.parentChatId !== parentChatId) return undefined;
    if (!this.host.chatState.has(id)) this.host.chatState.hydrate([meta]);
    return this.host.chatState.get(id)?.subagent ?? meta.subagent;
  }

  /** Apply one change to a subagent's record in memory and on disk. */
  private patch(
    chatId: string,
    change: (sub: ChatSubagentInfo) => ChatSubagentInfo,
    updatedAt?: number,
  ): void {
    const state = this.host.chatState.get(chatId);
    if (!state?.subagent) return;
    state.subagent = change(state.subagent);
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      ...(m.subagent ? { subagent: change(m.subagent) } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    }));
  }

  /** Settle once: stamp the outcome, hand the result to a blocked caller or to the parent. */
  private finish(chatId: string, outcome: 'done' | 'failed' | 'stopped', failure?: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state?.subagent || state.subagent.outcome !== undefined) return;
    const { parentChatId, label } = state.subagent;
    this.idlePendingSince.delete(chatId);
    this.idleNoticed.delete(chatId);
    const finishedAt = this.host.now();
    this.patch(chatId, (sub) => ({ ...sub, outcome, finishedAt }), finishedAt);
    const reply =
      outcome === 'done'
        ? lastAssistantMessage(state)?.content.trim() || '(no reply)'
        : outcome === 'failed'
          ? `FAILED — ${failure ?? state.lastError?.message ?? 'the turn ended in error'}`
          : 'stopped';
    const account = this.host.accountOf(chatId);
    // A blocked caller gets the result as its tool result, so it is not also delivered as a turn.
    const waited = this.settleWaiters(chatId, {
      status: outcome,
      reply,
      ...(account !== undefined ? { account } : {}),
    });
    if (!waited && outcome !== 'stopped') {
      // A wake that adds no assistant message would re-send the same report.
      const last = outcome === 'done' ? lastAssistantMessage(state) : undefined;
      if (last === undefined || last.seq !== state.deliveredReportSeq) {
        if (last !== undefined) state.deliveredReportSeq = last.seq;
        this.deliver(parentChatId, formatAgentReturn(label, chatId, reply));
      }
    }
    this.announce(chatId, outcome);
    this.host.emitState(parentChatId);
  }

  private announceOutOfCredit(chatId: string, sub: ChatSubagentInfo): void {
    const block = this.host.owed.parked(chatId)?.limit;
    this.announce(chatId, 'running', {
      outOfCredit: block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {},
    });
    // A caller blocked on `wait: true` keeps waiting for the real result.
    if (this.waiters.get(chatId)?.length) return;
    const on = block?.accountLabel === undefined ? '' : ` on ${block.accountLabel}`;
    const resume =
      block?.resetsAt === undefined
        ? 'It waits for credit to return.'
        : `It resumes automatically at ${spokenTime(block.resetsAt, Date.now(), accountTimeZone())}.`;
    this.deliver(
      sub.parentChatId,
      formatAgentReturn(
        sub.label,
        chatId,
        `OUT OF CREDIT (not an error) — usage limit reached${on}. ${resume} The agent is still alive: do not start a replacement.`,
      ),
    );
  }

  /** Deliver a host message into the parent; dropped when the parent is gone. */
  private deliver(parentChatId: string, message: string): void {
    if (!this.host.ensureLoaded(parentChatId)) {
      this.host.logger.warn(
        { parentChatId },
        'patch_delegate: parent chat gone, dropping delivery',
      );
      return;
    }
    void this.host
      .sendInput({ chatId: parentChatId, message, localId: randomUUID(), origin: 'machine' })
      .catch((err: unknown) =>
        this.host.events.backgroundFailure(
          parentChatId,
          'patch_delegate: delivery to parent failed',
          err,
        ),
      );
  }

  private announce(
    chatId: string,
    status: DelegateStatus,
    extras: { outOfCredit?: { resetsAt?: number } } = {},
  ): void {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (sub) this.emit(sub.parentChatId, chatId, sub.label, status, extras);
  }

  /** Live status ping for the parent's `patch_delegate` tool row, emitted under the parent's own chat id. */
  private emit(
    parentChatId: string,
    delegateId: string,
    label: string,
    status: DelegateStatus,
    extras: { outOfCredit?: { resetsAt?: number }; spunOffChatId?: string } = {},
  ): void {
    const { chatState, metaStore, events } = this.host;
    if (!chatState.has(parentChatId)) return;
    if (extras.outOfCredit) this.onCredit.add(delegateId);
    else this.onCredit.delete(delegateId);
    const live = status === 'running' || status === 'awaiting-permission';
    if (!live) {
      this.lastActivity.delete(delegateId);
      this.activitySent.delete(delegateId);
    }
    const userPaused =
      status === 'running' && chatState.get(delegateId)?.subagent?.userPaused === true;
    const model = chatState.get(delegateId)?.model ?? metaStore.read(delegateId)?.model;
    const ev: ChatDelegateUpdateEvent = {
      type: 'chat.delegate_update',
      chatId: parentChatId,
      delegateId,
      label,
      status,
      ...(live && !userPaused ? this.runFields(delegateId) : {}),
      ...(model !== undefined ? { model } : {}),
      ...(extras.outOfCredit ? { outOfCredit: extras.outOfCredit } : {}),
      ...(userPaused ? { paused: true } : {}),
      ...(extras.spunOffChatId !== undefined ? { spunOffChatId: extras.spunOffChatId } : {}),
      seq: events.nextSeq(parentChatId),
    };
    events.emit(ev);
  }

  /** When the current run began and when the subagent was last heard from; the second is remembered as sent. */
  private runFields(id: string): {
    runStartedAt?: number;
    lastActivityAt?: number;
    followUp?: boolean;
  } {
    const sub = this.host.chatState.get(id)?.subagent ?? this.host.metaStore.read(id)?.subagent;
    const startedAt = sub?.runStartedAt ?? this.host.metaStore.read(id)?.createdAt;
    // Quiet since the run began counts as "last active at the start".
    const seen = this.lastActivity.get(id);
    const lastActivityAt =
      seen !== undefined && (startedAt === undefined || seen >= startedAt) ? seen : startedAt;
    if (lastActivityAt !== undefined) this.activitySent.set(id, lastActivityAt);
    return {
      ...(startedAt !== undefined ? { runStartedAt: startedAt } : {}),
      ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
      ...(sub?.followUp ? { followUp: true } : {}),
    };
  }

  /** Restate each live subagent whose last-activity time moved: subagent events never reach the wire. */
  private refreshActivity(): void {
    for (const state of this.host.chatState.list()) {
      const sub = state.subagent;
      if (!sub || sub.outcome !== undefined || sub.userPaused) continue;
      if (this.onCredit.has(state.chatId)) continue;
      const seen = this.lastActivity.get(state.chatId);
      if (seen === undefined || seen === this.activitySent.get(state.chatId)) continue;
      this.announce(
        state.chatId,
        state.activity === 'awaiting-permission' ? 'awaiting-permission' : 'running',
      );
    }
  }

  /**
   * A subagent reports from the end of its own turn. If its session dies first
   * the parent would wait for ever: one with no turn running or queued, not
   * waiting on approval or credit, still unsettled on two sweeps in a row, fails.
   */
  private sweepOrphans(): void {
    const { chatState, owed } = this.host;
    const nowMs = this.host.now();
    const every = this.host.intervals.orphanSweepMs;
    const last = this.orphanSweepLastAt;
    this.orphanSweepLastAt = nowMs;
    if (last !== null && nowMs - last > every * 3) {
      // The host slept or stalled: children look idle only because their streams paused too.
      this.host.logger.warn(
        { gapMs: nowMs - last },
        'delegate orphan sweep resumed after a long gap: not failing children on stale sightings',
      );
      this.orphanSeen.clear();
      return;
    }
    const seen = new Set<string>();
    for (const state of chatState.list()) {
      const chatId = state.chatId;
      if (!state.subagent || state.subagent.outcome !== undefined) continue;
      if (this.host.hasRun(chatId)) {
        this.idlePendingSince.delete(chatId);
        this.idleNoticed.delete(chatId);
        continue;
      }
      if (state.activity === 'awaiting-permission') continue;
      if (this.host.hasScheduledWork(chatId)) {
        this.noticeIdle(chatId, state);
        continue;
      }
      this.idlePendingSince.delete(chatId);
      if (owed.parkedOnCredit(chatId) || this.host.retryArmed(chatId) || owed.retrying(chatId)) {
        continue;
      }
      if (this.orphanSeen.has(chatId)) {
        this.host.logger.warn(
          { chatId },
          'subagent session ended without reporting: failing it to its parent',
        );
        this.finish(chatId, 'failed', 'the session ended without returning a result');
      } else {
        seen.add(chatId);
      }
    }
    this.orphanSeen.clear();
    for (const id of seen) this.orphanSeen.add(id);
  }

  /** An idle subagent whose only reason to stay unsettled is a pending watch or wake is not failed, but its parent is told once. */
  private noticeIdle(chatId: string, state: ChatState): void {
    if (!state.subagent || this.idleNoticed.has(chatId)) return;
    const now = this.host.now();
    const since = this.idlePendingSince.get(chatId);
    if (since === undefined) {
      this.idlePendingSince.set(chatId, now);
      return;
    }
    if (now - since < this.host.intervals.idleNoticeMs) return;
    this.idleNoticed.add(chatId);
    const last = lastAssistantMessage(state)?.content.trim() || '(no message)';
    this.host.logger.warn(
      { chatId },
      'subagent idle on pending background work: telling its parent',
    );
    this.deliver(
      state.subagent.parentChatId,
      formatAgentReturn(
        state.subagent.label,
        chatId,
        `STILL WAITING, NO FINAL REPORT — the agent ended its turn and has been idle for ${Math.round((now - since) / 60_000)} min with a watch or wake pending. It is not finished. Its last message: ${last}\nWait, message it to resume it, or stop it.`,
      ),
    );
  }
}
