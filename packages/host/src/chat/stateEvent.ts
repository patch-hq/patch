import {
  isReservedSpecialThread,
  modelSupportsEffort,
  type ChatActivity,
  type ChatStateEvent,
  type PendingWake,
} from '@patch/wire';
import type { ChatLog } from '../chatLog.js';
import type { ChatState, ChatStateMap } from '../chatState.js';
import type { ChatMeta } from '../meta.js';
import type { MetaStore } from '../meta.js';
import type { OwedTurns } from '../owedTurn.js';
import type { TurnControl } from '../turnControl.js';
import type { WakeRecord, WakeScheduler } from '../wake.js';
import type { WatchScheduler } from '../watch.js';

export interface StateEventHost {
  readonly hostId: string;
  readonly chatLog: ChatLog;
  readonly chatState: ChatStateMap;
  readonly metaStore: MetaStore;
  now(): number;
  /** The chat's activity across all its branches. */
  aggregateActivity(chatId: string): ChatActivity;
  accountLabel?(model: string | undefined, accountId: string): string | undefined;
  readonly runningOnAccount: ReadonlyMap<string, string>;
  readonly waitingForWakeSince: ReadonlyMap<string, number>;
  readonly turnControl: Pick<TurnControl, 'wasUserEnded' | 'holdsGoal'>;
  readonly owed: Pick<OwedTurns, 'retrying'>;
  readonly wake: Pick<WakeScheduler, 'peek'>;
  readonly watch: Pick<WatchScheduler, 'count'>;
  permissionMode(chatId: string): ChatStateEvent['permissionMode'];
  runningDelegates(chatId: string): number;
  /** Messages a special thread's session has carried, from Patch's own record. */
  sessionMessages(chatId: string, meta: ChatMeta): number;
  /** One line of the latest message for a sidebar row, or null. */
  snippet(text: string): string | null;
}

/** The wire's `PendingWake`: what the bar renders, not the host's bookkeeping. */
function toPendingWake(rec: WakeRecord | null): PendingWake | null {
  if (!rec) return null;
  return {
    message: rec.message,
    fireAt: rec.fireAt,
    ...(rec.notAfter !== undefined ? { notAfter: rec.notAfter } : {}),
    ...(rec.every !== undefined ? { every: rec.every } : {}),
    // A loop absorbing a tick because the chat is busy: `fireAt` is stale until the
    // next one is armed, so surfaces read this instead of counting down to it.
    ...(rec.waiting === true ? { waiting: true } : {}),
  };
}

/**
 * The chat's `chat.state` frame, built whole on every emit so a surface that
 * joins late or reconnects converges on the truth without asking.
 */
export class StateEventBuilder {
  /** When each chat's current run began, from the first emit that showed it running. */
  private readonly runningSince = new Map<string, number>();
  private readonly sessionCache = new Map<
    string,
    { lastSeq: number; sessionId: string; info: NonNullable<ChatStateEvent['session']> }
  >();

  constructor(private readonly host: StateEventHost) {}

  isRunning(chatId: string): boolean {
    return this.host.chatState.get(chatId)?.activity === 'running';
  }

  /** What a chat is doing now; null for one this host does not have. */
  activity(chatId: string): ChatActivity | null {
    return this.host.chatState.get(chatId)?.activity ?? null;
  }

  /** Note the running edge a state emit is about to show. */
  observe(chatId: string): void {
    if (this.host.aggregateActivity(chatId) === 'running') {
      if (!this.runningSince.has(chatId)) this.runningSince.set(chatId, this.host.now());
    } else {
      this.runningSince.delete(chatId);
    }
  }

  build(chatId: string): ChatStateEvent | undefined {
    const s = this.host.chatState.get(chatId);
    if (!s) return undefined;
    const lastSeq = this.host.chatLog.recordedHighWater(chatId);
    return {
      type: 'chat.state',
      chatId,
      hostId: this.host.hostId,
      ...this.identity(s, lastSeq),
      ...this.goals(s),
      ...this.activityFields(s),
      ...this.background(s),
    };
  }

  private identity(s: ChatState, lastSeq: number) {
    const { chatId } = s;
    const h = this.host;
    const { chatLog } = h;
    const runningOn = h.runningOnAccount.get(chatId);
    const label = runningOn !== undefined ? h.accountLabel?.(s.model, runningOn) : undefined;
    const lastMessage = chatLog.lastMessage(chatId);
    const lastMessageSeq = chatLog.lastMessageSeq(chatId);
    return {
      ...(runningOn !== undefined && label !== undefined
        ? { account: { id: runningOn, label } }
        : {}),
      preferredAccountId: s.preferredAccountId ?? null,
      // How far this host's own log reaches; the server compares it with what it has committed.
      ...(lastSeq >= 0 ? { lastSeq } : {}),
      // What was said last (`preview` is the first prompt), so an unsubscribed surface can show it and mark it unread.
      lastMessagePreview: lastMessage === null ? null : h.snippet(lastMessage),
      // The unread dot counts agent messages only, not every record the log gains.
      ...(lastMessageSeq >= 0 ? { lastMessageSeq } : {}),
      ...(isReservedSpecialThread(chatId) ? { session: this.sessionInfo(chatId, lastSeq) } : {}),
      permissionMode: h.permissionMode(chatId),
      lastUpdated: s.lastUpdated,
      lastUserActivity: s.lastUserActivity,
      createdAt: s.createdAt,
      pinned: s.pinned,
      pinnedAt: s.pinnedAt,
      disabled: s.disabled,
      hidden: s.hidden,
      name: s.name,
      preview: s.preview,
      folder: s.folder,
      // The model the NEXT turn runs on; also the acknowledgement of a `chat.model_request`.
      ...(s.model !== undefined ? { model: s.model } : {}),
      // Omitted off the Claude backend, where "overridable but unset" would be a false reading.
      ...(modelSupportsEffort(s.model) ? { effort: s.effort ?? null } : {}),
      context: s.context ?? null,
    };
  }

  private goals(s: ChatState) {
    return {
      goal: s.goal,
      goalQueue: s.goalQueue,
      goalReminderEvery: s.goalReminderEvery,
      goalCheckInEvery: s.goalCheckInEvery,
      // A bare stop holds the goal; the turn control owns that fact, so it is read here, never copied.
      goalProgress:
        s.goalProgress && this.host.turnControl.holdsGoal(s.chatId)
          ? { ...s.goalProgress, pausedByStop: true }
          : s.goalProgress,
      lastGoal: s.lastGoal,
      reminder: s.reminder,
      reminderEvery: s.reminderEvery,
      todos: s.todos,
    };
  }

  /** Carried on every emit, not just the settling one, so a surface joining mid-turn knows what the idle frame will mean. */
  private activityFields(s: ChatState) {
    const { chatId } = s;
    return {
      turnOrigin: s.turnOrigin,
      // Whether the user killed the turn this state belongs to (spec/09 § A turn the user stopped).
      turnStopped: this.host.turnControl.wasUserEnded(chatId),
      // Whether an errored turn is final; the server reads it on the edge into `errored` to decide whether to notify.
      turnRetrying: this.host.owed.retrying(chatId),
      status: s.status,
      statusSummary: s.statusSummary,
      statusKind: s.statusKind,
      statusDeclared: s.declaredStatus !== null,
      // The closing text of the turn that ended (spec/09 § What the message says).
      turnSummary: s.turnSummary,
      snoozedUntil: s.snoozedUntil,
      snoozeRecords: s.snoozeRecords,
      runningSince: this.runningSince.get(chatId) ?? null,
    };
  }

  /** Read from the wake and watch records themselves: `0` is the positive claim that nothing is running. */
  private background(s: ChatState) {
    const { chatId } = s;
    const agents = this.host.runningDelegates(chatId);
    return {
      pendingWake: toPendingWake(this.host.wake.peek(chatId)),
      waitingForWakeSince: this.host.waitingForWakeSince.get(chatId) ?? null,
      backgroundTasks: this.host.watch.count(chatId) + agents,
      runningAgents: agents,
    };
  }

  private sessionInfo(chatId: string, lastSeq: number): ChatStateEvent['session'] {
    const sessionId = this.host.chatState.get(chatId)?.sessionId;
    const meta = this.host.metaStore.read(chatId);
    if (sessionId === undefined || !meta) return null;
    const cached = this.sessionCache.get(chatId);
    if (cached && cached.lastSeq === lastSeq && cached.sessionId === sessionId) return cached.info;
    const info = {
      messages: this.host.sessionMessages(chatId, meta),
      startedAt: meta.sessionStartedAt ?? meta.updatedAt,
    };
    this.sessionCache.set(chatId, { lastSeq, sessionId, info });
    return info;
  }
}
