import { randomUUID } from 'node:crypto';
import type { RunningItem } from '@patch/wire';
import { PROMPT_CATALOGUE, formatAgentReturn, spokenTime } from '@patch/wire';
import { prompts } from '../promptStore.js';
import { accountTimeZone } from '../accountTime.js';
import type { ChatState, ChatSubagentInfo } from '../chatState.js';
import { chatStateFromMeta, lastAssistantMessage } from '../chatState.js';
import { unmoved } from '../permission/folder.js';
import type { Work } from '../permission/work.js';
import { startUnder } from './confinement.js';
import type { ChatPart } from './context.js';
import { makePreviewSnippet } from './prompt.js';
import { MAX_ENDED_ITEMS } from './running.js';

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
 * Tools a `patch_agent` subagent never gets, on top of whatever the user has
 * switched off for the chat (spec/02 § Background work: talking to the user is
 * the parent's job). Fully-qualified MCP ids, same form as the user's own Tools-panel toggle (wire's
 * `patchToolId`).
 */
const DISALLOWED_PATCH_TOOLS = [
  'mcp__patch__patch_notify',
  'mcp__patch__patch_report',
  'mcp__patch__patch_call',
  'mcp__patch__patch_end_call',
  'mcp__patch__patch_switch_call',
  'mcp__patch__patch_play_audio',
  'mcp__patch__patch_speak',
  'mcp__patch__patch_ask_human',
  'mcp__patch__patch_decide',
  'mcp__patch__patch_offer_feature',
  'mcp__patch__patch_decisions',
  'mcp__patch__patch_artifact',
  'mcp__patch__patch_pad_create',
  'mcp__patch__patch_pad_update',
  'mcp__patch__patch_pad_reply',
  'mcp__patch__patch_pad_list',
  'mcp__patch__patch_pad_collect',
  'mcp__patch__patch_view_set',
  'mcp__patch__patch_view_patch',
  'mcp__patch__patch_view_read',
  'mcp__patch__patch_experimental_list',
  // A subagent's final reply IS its report: the host hands it to the parent.
  // Offering a way to "send it to the parent" (refused: there is no side
  // branch, and the parent is not addressable) let the child swap the report
  // for a note about the failure.
  'mcp__patch__patch_send_back',
  'mcp__patch__patch_send_to',
];

/** Appended to a `patch_agent` child's system prompt: its final reply already reaches the parent. */
export const SUBAGENT_REPLY_INSTRUCTION = PROMPT_CATALOGUE.get('agent.subagent-reply').default;

export type DelegatesHost = ChatPart<
  | 'sessionTurns'
  | 'accounts'
  | 'pending'
  | 'startup'
  | 'turnControl'
  | 'spawner'
  | 'lifecycle'
  | 'stopChat'
  | 'intake'
  | 'permissionMode'
  | 'running'
  | 'goals',
  'generateChatId' | 'agentDefaultModel' | 'accountService'
>;

/**
 * Durable subagents (spec/06 § Cross-chat tools — patch_delegate). A subagent is
 * an ordinary chat carrying `subagent`, which is the one record of its outcome
 * and pause; this module owns everything else: who is waiting on a result and
 * when it was last heard from. A parent learns each outcome from the end of the
 * child's turn (`onTurnSettled`), never from a timer.
 */
export class Delegates {
  /** Subagent id → resolvers of callers blocked on it (`wait: true`). A restart drops them, and the delivery path takes over. */
  private readonly waiters = new Map<string, Array<(r: DelegateResult) => void>>();
  /** Host epoch ms of the last event each subagent produced. */
  private readonly lastActivity = new Map<string, number>();
  /** The wait each subagent's parent was last told of, so a wait is announced once. */
  private readonly announced = new Map<string, number>();

  constructor(private readonly host: DelegatesHost) {}

  private accountOf(chatId: string): string | undefined {
    const ranOn = this.host.accounts.ranOn.get(chatId);
    return ranOn === undefined ? undefined : (this.host.opts.accountService.label(ranOn) ?? ranOn);
  }

  isDelegate(chatId: string): boolean {
    return this.host.chatState.get(chatId)?.subagent !== undefined;
  }

  /** The chat is a goal's judge chat, which answers through its verdict and not as a report to its parent. */
  isJudge(chatId: string): boolean {
    return this.host.chatState.get(chatId)?.subagent?.judge !== undefined;
  }

  /** The parent's agents: its subagents but not the judge chats of its goals. */
  private agentsOf(parentChatId: string): ChatState[] {
    return this.host.chatState
      .childrenOf(parentChatId)
      .filter((s) => s.subagent!.judge === undefined);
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

  /** The parent's subagents that have not finished. */
  running(parentChatId: string): Array<{ chatId: string; label: string }> {
    return this.agentsOf(parentChatId)
      .filter((s) => s.subagent!.outcome === undefined)
      .map((s) => ({ chatId: s.chatId, label: s.subagent!.label }));
  }

  liveCount(parentChatId: string): number {
    return this.running(parentChatId).length;
  }

  /** The chats with an agent still running, for the running list to publish at start. */
  liveParents(): string[] {
    return this.host.chatState.parentsOfUnsettled();
  }

  /** Whether anything is still carrying the subagent's work: a turn, a queued or owed one, a pause, or work it armed. */
  private isCarried(s: ChatState): boolean {
    const { turnControl, intake, pending, sessionTurns } = this.host;
    return (
      turnControl.isRunning(s.chatId) ||
      intake.pumping.has(s.chatId) ||
      sessionTurns.owes(s.chatId) ||
      s.subagent!.userPaused === true ||
      pending.hasScheduledWork(s.chatId)
    );
  }

  /** What a subagent is doing, or how it ended. */
  private statusOf(s: ChatState): DelegateStatus {
    const sub = s.subagent!;
    if (sub.outcome !== undefined) return sub.outcome;
    // Nothing carries it and it never settled (its turn failed or its folder
    // vanished): it is over, whatever its last recorded activity says.
    if (!this.isCarried(s)) return 'failed';
    return s.activity === 'awaiting-permission' ? 'awaiting-permission' : 'running';
  }

  /** Every subagent the parent has loaded, newest first: cheap enough for every chat's state. */
  list(parentChatId: string): DelegateSummary[] {
    return this.summarise(this.agentsOf(parentChatId));
  }

  /**
   * Every subagent the parent has created, loaded or not, newest first. A settled one that is not
   * loaded is read from its meta for this call and not kept, which scans every chat: for the
   * parent asking by name, never per chat or per event.
   */
  listAll(parentChatId: string): DelegateSummary[] {
    const out = new Map<string, ChatState>();
    for (const s of this.agentsOf(parentChatId)) out.set(s.chatId, s);
    for (const m of this.host.metaStore.list()) {
      if (
        m.subagent?.parentChatId === parentChatId &&
        m.subagent.judge === undefined &&
        !out.has(m.chatId)
      ) {
        out.set(m.chatId, chatStateFromMeta(m));
      }
    }
    return this.summarise([...out.values()]);
  }

  private summarise(children: ChatState[]): DelegateSummary[] {
    return children
      .map((s): DelegateSummary => {
        const sub = s.subagent!;
        return {
          id: s.chatId,
          label: sub.label,
          status: this.statusOf(s),
          ...(sub.userPaused && sub.outcome === undefined ? { paused: true } : {}),
          createdAt: s.createdAt,
          finishedAt: sub.finishedAt ?? null,
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** The parent's subagents as running-list items: the live ones, and the most recently ended. */
  runningItems(parentChatId: string): RunningItem[] {
    const items = this.agentsOf(parentChatId).map((s): RunningItem => {
      const sub = s.subagent!;
      const status = this.statusOf(s);
      const live = status === 'running' || status === 'awaiting-permission';
      const startedAt = sub.runStartedAt ?? s.createdAt;
      const seen = this.lastActivity.get(s.chatId);
      const wait = live ? this.host.sessionTurns.waitOf(s.chatId) : undefined;
      const block = wait?.reason.kind === 'limit' ? wait.reason.limit : undefined;
      return {
        kind: 'agent',
        id: s.chatId,
        label: sub.label,
        status: live && sub.userPaused ? 'paused' : status,
        startedAt,
        ...(live && !sub.userPaused
          ? { lastActivityAt: seen !== undefined && seen >= startedAt ? seen : startedAt }
          : {}),
        canStop: live,
        ...(live ? {} : { endedAt: sub.finishedAt ?? s.lastUpdated }),
        ...(s.model !== undefined ? { model: s.model } : {}),
        ...(sub.callId !== undefined ? { callId: sub.callId } : {}),
        ...(sub.followUp ? { followUp: true } : {}),
        ...(block !== undefined
          ? { outOfCredit: block?.resetsAt !== undefined ? { resetsAt: block.resetsAt } : {} }
          : {}),
      };
    });
    const ended = items.filter((i) => i.endedAt !== undefined);
    return [
      ...items.filter((i) => i.endedAt === undefined),
      ...ended.sort((a, b) => b.endedAt! - a.endedAt!).slice(0, MAX_ENDED_ITEMS),
    ];
  }

  /** A new subagent of `parentChatId`, worked out in full: what it needs, and what starts it. */
  prepare(opts: {
    parentChatId: string;
    prompt: string;
    /** Short name for the agent; shown on its rows and its return. Defaults to a snippet of the prompt. */
    title?: string;
    model?: string;
    folder?: string;
    /** A stored account id to lock the subagent to. Absent: automatic routing. */
    preferredAccountId?: string;
    /** Tools withheld from this subagent (SDK tool names or `mcp__…` ids), on top of the parent's own switched-off ones. */
    disallowedTools?: string[];
    /** The caller blocks for the result: `result` resolves when the subagent settles and the host does not also deliver it as a `[from]` turn. */
    wait?: boolean;
    /** The parent's tool-use id for the patch_agent call. */
    callId?: string;
  }): Work<{ id: string; label: string; result?: Promise<DelegateResult> }> {
    const parent = this.host.chatState.require(opts.parentChatId);
    const label = opts.title?.trim() || (makePreviewSnippet(opts.prompt) ?? 'subagent');
    const start = startUnder(parent, {
      kind: 'subagent',
      folder: opts.folder,
      disallowedTools: opts.disallowedTools,
      prompt: opts.prompt,
      name: label,
      model: opts.model,
      preferredAccountId: opts.preferredAccountId,
    });
    const model = opts.model ?? this.host.opts.agentDefaultModel?.() ?? parent.model;
    // A lock is only ever a person's choice for that chat: an agent does not inherit its parent's.
    const { preferredAccountId } = opts;
    const chat = {
      folder: start.folder,
      name: label,
      ...(model !== undefined ? { model } : {}),
      permissionMode: start.permissionMode,
      ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
      prompt: opts.prompt,
      subagent: {
        parentChatId: opts.parentChatId,
        label,
        ...(start.disallowedTools.length ? { disallowedTools: start.disallowedTools } : {}),
      },
    };
    // Not part of what is approved: the same request sent again comes from another call.
    const from = opts.callId !== undefined ? { callId: opts.callId } : {};
    return {
      uses: start.needs,
      value: { chat, folder: start.pinned },
      run: async () => {
        // Allocated here so the waiter is registered before the first turn can settle.
        const chatId = this.host.opts.generateChatId();
        const result = opts.wait ? this.wait(chatId) : undefined;
        try {
          await this.host.spawner.spawn({
            ...chat,
            chatId,
            folder: unmoved(start.pinned!),
            subagent: { ...chat.subagent, ...from },
          });
        } catch (err) {
          this.waiters.delete(chatId);
          throw err;
        }
        this.host.running.changed(opts.parentChatId);
        return { id: chatId, label, ...(result ? { result } : {}) };
      },
    };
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
      await this.host.intake.sendInput({
        chatId: opts.id,
        message: opts.message,
        localId: randomUUID(),
        origin: 'machine',
        restricted: this.host.permissionMode.restrictedNow(opts.parentChatId),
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
    await this.host.lifecycle.stopAllWork(id);
    this.finish(id, 'stopped');
    return true;
  }

  /** Stop every unfinished subagent of the parent, and theirs: archiving or deleting a parent stops its children. */
  async stopAllOf(parentChatId: string): Promise<void> {
    const children = this.host.chatState
      .childrenOf(parentChatId)
      .filter((c) => c.subagent!.outcome === undefined);
    await Promise.all(
      children.map(async (child) => {
        await this.host.lifecycle.stopAllWork(child.chatId);
        this.finish(child.chatId, 'stopped');
      }),
    );
  }

  /** The user pauses a running subagent: its turn is interrupted but not settled, and it keeps its context. */
  async pause(parentChatId: string, id: string): Promise<boolean> {
    const sub = this.own(parentChatId, id);
    if (!sub || sub.outcome !== undefined) return false;
    if (sub.userPaused) return true;
    this.patch(id, ({ userPaused: _u, ...rest }) => ({ ...rest, userPaused: true }));
    await this.host.stopChat(id, 'other');
    this.changed(id);
    return true;
  }

  async resume(parentChatId: string, id: string): Promise<boolean> {
    const sub = this.own(parentChatId, id);
    if (!sub || sub.outcome !== undefined || !sub.userPaused) return false;
    // Not awaited: the call settles with the turn it starts, the agent's whole next run.
    void this.host.intake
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
    // What it could not use as a subagent stays off, now on the chat's own list.
    const off = [...new Set([...(state.disabledTools ?? []), ...(sub.disallowedTools ?? [])])];
    if (off.length > 0) state.disabledTools = off;
    this.host.metaStore.update(id, (m) => {
      const { subagent: _s, ...rest } = m;
      return {
        ...rest,
        disabledTools: state.disabledTools,
        spawnedByChatId: parentChatId,
        updatedAt: this.host.now(),
      };
    });
    delete state.subagent;
    this.host.chatState.reindex(id);
    state.spawnedByChatId = parentChatId;
    this.lastActivity.delete(id);
    this.settleWaiters(id, {
      status: 'stopped',
      reply: 'The user spun this agent off into its own chat.',
    });
    this.host.spawner.emitSpawned(id, parentChatId);
    this.host.emitState(id);
    this.host.running.changed(parentChatId);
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
    this.changed(chatId);
  }

  /** A turn is starting: a paused or credit-parked subagent is running again. */
  onTurnStarting(chatId: string): void {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (!sub) return;
    if (sub.userPaused) this.patch(chatId, ({ userPaused: _u, ...rest }) => rest);
    this.changed(chatId);
  }

  /** The chat's disabled tools, widened for a subagent: talking to the user is its parent's job. */
  disabledTools(chatId: string, base: string[] | undefined): string[] | undefined {
    const sub = this.host.chatState.get(chatId)?.subagent;
    if (!sub) return base;
    return [...(base ?? []), ...(sub.disallowedTools ?? []), ...DISALLOWED_PATCH_TOOLS];
  }

  /** What a subagent's system prompt adds: its final reply already reaches the parent. */
  replyInstruction(chatId: string): string | undefined {
    return this.host.metaStore.read(chatId)?.subagent
      ? prompts.text('agent.subagent-reply')
      : undefined;
  }

  noteActivity(chatId: string): void {
    this.lastActivity.set(chatId, this.host.now());
    this.changed(chatId, { quiet: true });
  }

  /** The subagent's own state changed: its parent's running list may show it. */
  private changed(chatId: string, opts?: { quiet?: boolean }): void {
    const parent = this.host.chatState.get(chatId)?.subagent?.parentChatId;
    if (parent !== undefined) this.host.running.changed(parent, opts);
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
    if (sub.judge !== undefined) return this.host.goals.judgeSettled(chatId);
    const wait = this.host.sessionTurns.waitOf(chatId);
    if (sub.userPaused) {
      // The stop that ended this turn is not a settle: it stays alive and unreported.
      this.changed(chatId);
    } else if (this.host.turnControl.endedBy(chatId) !== undefined) {
      this.finish(chatId, 'stopped');
    } else if (wait !== undefined && wait.reason.kind !== 'limit') {
      // Waiting for its provider is not an end: the turn goes on when the connection is back.
      this.changed(chatId);
    } else if (wait !== undefined) {
      // Out of credit is a wait, not an end: the chat settles when the turn has run.
      if (this.announced.get(chatId) === wait.since) this.changed(chatId);
      else {
        this.announced.set(chatId, wait.since);
        this.announceOutOfCredit(chatId, sub);
      }
    } else if (state.activity === 'idle') {
      // A turn that ends with its own watch or wake pending is a progress note,
      // not the result; settling would hand the parent the note as the report.
      if (this.host.pending.hasScheduledWork(chatId)) this.changed(chatId);
      else this.finish(chatId, 'done');
    } else if (state.activity === 'errored') {
      this.finish(chatId, 'failed');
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
    this.host.chatState.reindex(chatId);
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      ...(m.subagent ? { subagent: change(m.subagent) } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    }));
  }

  /** Settle once: stamp the outcome, hand the result to a blocked caller or to the parent. */
  private finish(chatId: string, outcome: 'done' | 'failed' | 'stopped'): void {
    const state = this.host.chatState.get(chatId);
    if (!state?.subagent || state.subagent.outcome !== undefined) return;
    const { parentChatId, label } = state.subagent;
    this.lastActivity.delete(chatId);
    this.announced.delete(chatId);
    const finishedAt = this.host.now();
    this.patch(chatId, (sub) => ({ ...sub, outcome, finishedAt }), finishedAt);
    const reply =
      outcome === 'done'
        ? lastAssistantMessage(state)?.content.trim() || '(no reply)'
        : outcome === 'failed'
          ? `FAILED — ${state.lastError?.message || 'the agent stopped before finishing'}`
          : 'stopped';
    const account = this.accountOf(chatId);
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
        this.deliver(parentChatId, formatAgentReturn(label, chatId, reply), chatId);
      }
    }
    this.host.running.changed(parentChatId);
  }

  private announceOutOfCredit(chatId: string, sub: ChatSubagentInfo): void {
    const wait = this.host.sessionTurns.waitOf(chatId);
    const block = wait?.reason.kind === 'limit' ? wait.reason.limit : undefined;
    this.changed(chatId);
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
      chatId,
    );
  }

  /** Deliver a host message into the parent; dropped when the parent is gone. */
  private deliver(parentChatId: string, message: string, from: string): void {
    const restricted = this.host.permissionMode.restrictedNow(from);
    if (!this.host.startup.ensureLoaded(parentChatId)) {
      this.host.logger.warn(
        { parentChatId },
        'patch_delegate: parent chat gone, dropping delivery',
      );
      return;
    }
    void this.host.intake
      .sendInput({
        chatId: parentChatId,
        message,
        localId: randomUUID(),
        origin: 'machine',
        restricted,
      })
      .catch((err: unknown) =>
        this.host.events.backgroundFailure(
          parentChatId,
          'patch_delegate: delivery to parent failed',
          err,
        ),
      );
  }
}
