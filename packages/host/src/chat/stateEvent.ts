import {
  isReservedSpecialThread,
  modelSupportsEffort,
  type ChatActivity,
  type ChatStateEvent,
  type PendingWake,
} from '@patch/wire';
import type { ChatPart } from './context.js';
import { goalPhase, goalSetView } from './goalSet.js';
import { decisionViews, hasOpenDecisions } from './decisions.js';
import { makePreviewSnippet } from './prompt.js';
import { stoppedByField } from './events.js';
import type { ChatState } from '../chatState.js';
import type { WakeRecord } from '../wake.js';
import type { Waiting } from './runner/trackRunner.js';

export type StateEventHost = ChatPart<
  | 'chatLog'
  | 'accounts'
  | 'turnControl'
  | 'sessionTurns'
  | 'wake'
  | 'running'
  | 'permissionMode'
  | 'specialThread'
  | 'pending'
  | 'permissions'
  | 'intake'
  | 'folderTrust'
  | 'screen',
  'hostId' | 'accountService' | 'turnSpokenInCall'
>;

/** Since when the chat's turn has waited for the host to be fully awake. */
function waitingForWake(wait: Waiting | undefined): number | null {
  return wait?.reason.kind === 'darkWake' ? wait.reason.since : null;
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

  /**
   * Status in the sidebar as a WHOLE (spec/04 § Branching — "working if any
   * branch is working, needs-you if any branch needs you"). The active
   * branch's own activity is the floor — unchanged from before branches could
   * run in parallel — raised by any OTHER branch currently running or
   * awaiting permission. `errored` never raises past what the active branch
   * itself reports: a side branch failing silently is not something the
   * sidebar escalates on its own.
   */
  aggregateActivity(chatId: string): ChatActivity {
    const state = this.host.chatState.get(chatId);
    if (!state) return 'idle';
    // `awaiting-permission` outranks `running`: it is the more specific,
    // more actionable state (the single-branch model never shows both at
    // once for the same turn — a question always wins), so a side branch
    // blocked on one must not be masked by another branch merely running.
    const rank: Record<ChatActivity, number> = {
      'awaiting-permission': 3,
      running: 2,
      errored: 1,
      idle: 0,
    };
    let best = this.activity(chatId) ?? 'idle';
    if (this.host.turnControl.sideTurnRunning(chatId) && rank.running > rank[best])
      best = 'running';
    // Whatever the turn is parked on (an approval, a question, a hand-off) is the
    // same "waiting on you" to the sidebar and the notifier alike.
    if (this.host.turnControl.blockers(chatId).length > 0) best = 'awaiting-permission';
    return best;
  }

  isRunning(chatId: string): boolean {
    return this.activity(chatId) === 'running';
  }

  /**
   * What the chat's own turn is doing now; null for a chat this host does not have. `running` is read from its session
   * (`ChatStateMap.setWorking`), so it cannot show without a live turn.
   */
  activity(chatId: string): ChatActivity | null {
    return this.host.chatState.get(chatId)?.activity ?? null;
  }

  /** Note the running edge a state emit is about to show. */
  observe(chatId: string): void {
    if (this.aggregateActivity(chatId) === 'running') {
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
      hostId: this.host.opts.hostId,
      ...this.identity(s, lastSeq),
      ...this.goals(s),
      ...this.activityFields(s),
      ...this.background(s),
      // The session this chat has on the host's computer; `null` clears one a surface still holds.
      screen: this.host.screen.session.viewOf(chatId) ?? null,
    };
  }

  private identity(s: ChatState, lastSeq: number) {
    const { chatId } = s;
    const h = this.host;
    const { chatLog } = h;
    const runningOn = h.accounts.ranOn.get(chatId);
    const label = runningOn !== undefined ? h.opts.accountService.label(runningOn) : undefined;
    const lastMessage = chatLog.lastMessage(chatId);
    const lastMessageSeq = chatLog.lastMessageSeq(chatId);
    return {
      ...(runningOn !== undefined && label !== undefined
        ? { account: { id: runningOn, label } }
        : {}),
      preferredAccountId: s.preferredAccountId ?? null,
      // How far this host's own log reaches; the server compares it with what it has committed.
      ...(lastSeq >= 0 ? { lastSeq } : {}),
      ...(s.subagent !== undefined ? { subagentOf: s.subagent.parentChatId } : {}),
      // What was said last (`preview` is the first prompt), so an unsubscribed surface can show it and mark it unread.
      lastMessagePreview: lastMessage === null ? null : makePreviewSnippet(lastMessage),
      // The unread dot counts agent messages only, not every record the log gains.
      ...(lastMessageSeq >= 0 ? { lastMessageSeq } : {}),
      ...(isReservedSpecialThread(chatId) ? { session: this.sessionInfo(chatId, lastSeq) } : {}),
      permissionMode: h.permissionMode.of(chatId),
      lastUpdated: s.lastUpdated,
      lastActivityAt: s.lastActivityAt,
      lastUserActivity: s.lastUserActivity,
      createdAt: s.createdAt,
      pinned: s.pinned,
      pinnedAt: s.pinnedAt,
      disabled: s.disabled,
      // Hidden is the person's intent; a chat that needs them shows regardless, and re-hides when that settles.
      hidden: s.hidden && !this.needsUser(s.chatId),
      name: s.name,
      preview: s.preview,
      folder: s.folder,
      // Always said, so a surface drops its chip the moment the folder is trusted.
      folderUntrusted: h.folderTrust.isUntrusted(s.folder),
      folderCanUntrust: h.folderTrust.canUntrust(s.folder),
      // Always said, so every surface shows the same switches and an empty list turns them back on.
      disabledTools: s.disabledTools ?? [],
      // The model the NEXT turn runs on; also the acknowledgement of a `chat.model_request`.
      ...(s.model !== undefined ? { model: s.model } : {}),
      // Omitted off the Claude backend, where "overridable but unset" would be a false reading.
      ...(modelSupportsEffort(s.model) ? { effort: s.effort ?? null } : {}),
      context: s.context ?? null,
    };
  }

  /**
   * The chat is stopped on a person: a permission or question it is parked on, a status it
   * declared, or a turn that failed. Hidden shows a chat through this, and hides it
   * again when it settles.
   */
  needsUser(chatId: string): boolean {
    const state = this.host.chatState.get(chatId);
    if (!state) return false;
    return (
      state.declaredStatus !== null ||
      hasOpenDecisions(state) ||
      this.host.permissions.hasPending(chatId) ||
      this.aggregateActivity(chatId) === 'awaiting-permission' ||
      this.attention(chatId) !== null
    );
  }

  /**
   * Why the chat is stuck, in words; null when it is not: its last turn failed, or it waits for credit.
   */
  attention(chatId: string): string | null {
    if (this.aggregateActivity(chatId) === 'errored') return 'its last turn failed';
    const wait = this.host.sessionTurns.waitOf(chatId)?.reason.kind;
    if (wait === 'limit') return 'it is waiting for credit';
    if (wait === 'signedOut') return 'it is waiting for a sign-in';
    return null;
  }

  private goals(s: ChatState) {
    const { goalSet } = s;
    return {
      goalSet: goalSet
        ? goalSetView(goalSet, goalPhase(goalSet, this.host.pending.atRest(s.chatId)))
        : null,
      reminder: s.reminder,
      reminderEvery: s.reminderEvery,
      todos: s.todos,
      decisions: decisionViews(s),
    };
  }

  /** Carried on every emit, not just the settling one, so a surface joining mid-turn knows what the idle frame will mean. */
  private activityFields(s: ChatState) {
    const { chatId } = s;
    return {
      turnOrigin: s.turnOrigin,
      // Whether the user killed the turn this state belongs to (spec/09 § A turn the user stopped).
      ...stoppedByField(this.host.turnControl.endedBy(chatId)),
      status: s.status,
      statusSummary: s.statusSummary,
      statusKind: s.statusKind,
      statusDeclared: s.declaredStatus !== null,
      ...(s.declaredStatus?.items ? { statusItems: s.declaredStatus.items } : {}),
      // The closing text of the turn that ended (spec/09 § What the message says).
      turnSummary: s.turnSummary,
      // The user heard the settled turn in a call, so the doorbell stays quiet (spec/09 §
      // Said in a call). Only on a settled frame: a running one belongs to the next turn.
      ...(s.activity !== 'running' && this.host.opts.turnSpokenInCall?.(chatId) === true
        ? { turnSpokenInCall: true }
        : {}),
      snoozedUntil: s.snoozedUntil,
      snoozeRecords: s.snoozeRecords,
      runningSince: this.runningSince.get(chatId) ?? null,
    };
  }

  /** `0` is the positive claim that nothing is running. */
  private background(s: ChatState) {
    const { chatId } = s;
    const { running, agents } = this.host.running.counts(chatId);
    return {
      pendingWake: toPendingWake(this.host.wake.peek(chatId)),
      waitingForWakeSince: waitingForWake(this.host.sessionTurns.waitOf(chatId)),
      backgroundTasks: running,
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
      messages: this.host.specialThread.sessionMessages(chatId, meta),
      startedAt: meta.sessionStartedAt ?? meta.updatedAt,
    };
    this.sessionCache.set(chatId, { lastSeq, sessionId, info });
    return info;
  }
}
