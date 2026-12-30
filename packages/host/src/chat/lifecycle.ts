import { dirname, join } from 'node:path';
import { setAsideMovedChat, type ChatMovePaths } from '../chatMove.js';
import { patchHomeOf } from '../meta.js';
import { isReservedSpecialThread, type ReminderEvery } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import type { ChatMeta } from '../meta.js';
import { assertOrdinaryThread } from './errors.js';
import { releaseComputer } from './computer.js';
import type { ChatPart } from './context.js';

export function sameEvery(a: ReminderEvery | null, b: ReminderEvery | null): boolean {
  return a === b || (a !== null && b !== null && a.unit === b.unit && a.n === b.n);
}

export type StateChange = (state: ChatState, now: number) => Partial<ChatMeta> | null;

export type LifecycleHost = ChatPart<
  | 'snooze'
  | 'watch'
  | 'wake'
  | 'browser'
  | 'screen'
  | 'goals'
  | 'stopChat'
  | 'delegates'
  | 'sessionTurns'
  | 'chatLog'
  | 'contextCapture'
  | 'branches'
  | 'startup'
  | 'admission'
  | 'turnControl'
  | 'intake'
>;

export class ChatLifecycle {
  /** Chats leaving this host, which take no new turns. */
  readonly movingOut = new Set<string>();

  constructor(private readonly host: LifecycleHost) {}

  /**
   * `change` edits the state and returns the meta fields to persist, or null when
   * nothing changed; surfaces get the stored state either way. `touch: false`: not
   * activity, so `updatedAt` stays. `emit: false`: the caller emits once it is done.
   */
  changeChat(
    chatId: string,
    change: StateChange,
    o: { touch?: boolean; emit?: boolean } = {},
  ): boolean {
    const state = this.host.chatState.require(chatId);
    const now = this.host.now();
    const patch = change(state, now);
    if (patch !== null) {
      if (o.touch !== false) {
        state.lastUpdated = now;
        state.lastActivityAt = now;
      }
      this.host.metaStore.update(chatId, (m) => ({
        ...m,
        ...patch,
        updatedAt: o.touch === false ? m.updatedAt : now,
      }));
    }
    if (patch === null || o.emit !== false) this.host.emitState(chatId);
    return patch !== null;
  }

  async setPinned(chatId: string, pinned: boolean): Promise<void> {
    this.changeChat(chatId, (state, now) => {
      if (state.pinned === pinned) return null;
      state.pinned = pinned;
      state.pinnedAt = pinned ? now : null;
      return { pinned, pinnedAt: pinned ? now : null };
    });
  }

  /** A name that is only whitespace clears it. The summariser never overwrites a set name. A rename is not activity: the chat keeps its place in the list. */
  async setName(chatId: string, name: string | null): Promise<void> {
    this.host.chatState.require(chatId);
    assertOrdinaryThread(chatId, 'setName', 'renamed');
    const trimmed = name === null || name.trim() === '' ? null : name.trim();
    this.changeChat(
      chatId,
      (state) => {
        if (state.name === trimmed) return null;
        state.name = trimmed;
        return { name: trimmed };
      },
      { touch: false },
    );
  }

  async setReminder(
    chatId: string,
    reminder: string | null,
    every: ReminderEvery | null = null,
  ): Promise<void> {
    const cadence = reminder === null ? null : every;
    this.changeChat(chatId, (state, now) => {
      if (state.reminder === reminder && sameEvery(state.reminderEvery, cadence)) return null;
      state.reminder = reminder;
      state.reminderEvery = cadence;
      state.reminderTurnsSince = 0;
      state.reminderLastAt = now;
      return { reminder, reminderEvery: cadence };
    });
  }

  /** The real "off" switch for special threads, which archive refuses. */
  async setDisabled(chatId: string, disabled: boolean): Promise<void> {
    this.host.chatState.require(chatId);
    if (!isReservedSpecialThread(chatId))
      throw new Error(`setDisabled: ${chatId} is not a special thread`);
    this.changeChat(chatId, (state) => {
      if (state.disabled === disabled) return null;
      state.disabled = disabled;
      return { disabled };
    });
  }

  /** Archived means stopped: status first, so anything racing the stop already sees it. */
  async setArchived(chatId: string, archived: boolean): Promise<void> {
    this.host.chatState.require(chatId);
    if (archived) {
      assertOrdinaryThread(chatId, 'setArchived', 'archived');
      this.host.snooze.clearBack(chatId);
    }
    const changed = this.moveTo(chatId, archived ? 'archived' : 'active', archived);
    if (!changed) return;
    if (archived) {
      const stopped = this.workToStop(chatId);
      this.host.metaStore.update(chatId, (m) => ({
        ...m,
        archiveStopped: stopped.length > 0 ? stopped : undefined,
      }));
      await this.stopAllWork(chatId);
      await this.host.sessionTurns.close(chatId, 'archive');
      releaseComputer(this.host, chatId);
    } else {
      this.announceArchiveStopped(chatId);
    }
    this.host.emitState(chatId);
  }

  async setDeleted(chatId: string, deleted: boolean): Promise<void> {
    if (!this.moveTo(chatId, deleted ? 'deleted' : 'active', false)) return;
    if (deleted) {
      await this.host.sessionTurns.close(chatId, 'delete');
      await this.stopAllWork(chatId);
      await this.host.goals.retire(chatId);
      releaseComputer(this.host, chatId);
    }
    this.host.emitState(chatId);
  }

  private moveTo(chatId: string, desired: ChatState['status'], archived: boolean): boolean {
    return this.changeChat(
      chatId,
      (state, now) => {
        if (state.status === desired) return null;
        state.status = desired;
        state.archivedAt = archived ? now : null;
        const patch = { status: desired, archivedAt: state.archivedAt };
        if (desired === 'active') return patch;
        return { ...patch, tokenEpoch: (this.host.metaStore.read(chatId)?.tokenEpoch ?? 0) + 1 };
      },
      { emit: false },
    );
  }

  /** A hidden chat is running, so only an active ordinary chat can be hidden. */
  async setHidden(chatId: string, hidden: boolean): Promise<void> {
    const state = this.host.chatState.require(chatId);
    if (hidden) assertOrdinaryThread(chatId, 'setHidden', 'hidden');
    if (hidden && state.status !== 'active') {
      throw new Error(
        `setHidden: only an active chat can be hidden (${chatId} is ${state.status})`,
      );
    }
    this.changeChat(
      chatId,
      (_, now) => {
        // Hiding a hidden chat again counts: something showed it, and the person has now seen that.
        if (!hidden && !state.hidden) return null;
        if (state.hidden !== hidden) {
          const notice = hidden ? 'hidden' : 'shown';
          state.hiddenNotice =
            state.hiddenNotice !== null && state.hiddenNotice !== notice ? null : notice;
        }
        state.hidden = hidden;
        state.hiddenAt = hidden ? now : 0;
        this.host.snooze.bumpForSectionMove(state);
        return { hidden, hiddenAt: state.hiddenAt };
      },
      { touch: false },
    );
  }

  /** Everything the chat has in motion ends: its turn, its watches and wake, its goals and its subagents. A plain stop ends only the turn. */
  async stopAllWork(chatId: string): Promise<void> {
    const { host } = this;
    await Promise.all([host.stopChat(chatId, 'other'), host.delegates.stopAllOf(chatId)]);
    host.wake.cancel(chatId);
    for (const rec of host.watch.list(chatId)) {
      if (rec.status === 'running') host.watch.stop(chatId, rec.taskId);
    }
    await host.sessionTurns.stopOthers(chatId, 'other');
  }

  private workToStop(chatId: string): string[] {
    const lines: string[] = [];
    for (const rec of this.host.watch.list(chatId)) {
      if (rec.status === 'running') lines.push(`background task "${rec.description}"`);
    }
    if (this.host.wake.peek(chatId) !== null) lines.push('scheduled wake');
    for (const m of this.host.metaStore.list()) {
      if (
        m.subagent?.parentChatId === chatId &&
        m.subagent.outcome === undefined &&
        m.subagent.judge === undefined
      ) {
        lines.push(`subagent "${m.subagent.label}"`);
      }
    }
    return lines;
  }

  private announceArchiveStopped(chatId: string): void {
    const stopped = this.host.metaStore.read(chatId)?.archiveStopped;
    if (!stopped || stopped.length === 0) return;
    const text = `Chat was archived · stopped: ${stopped.join(', ')}. No results will arrive from these.`;
    this.host.events.notice(chatId, text, { type: 'notice', text });
  }

  /**
   * The chat shows the user a report: it comes out of Archived and shows through Hidden or Snoozed
   * while it stands. It sends no notification.
   */
  async declareReport(chatId: string, text: string): Promise<void> {
    const state = this.host.chatState.require(chatId);
    const at = this.host.now();
    const declared = { kind: 'report' as const, text, at };
    state.declaredStatus = declared;
    state.statusKind = 'report';
    state.statusSummary = text;
    this.host.metaStore.update(chatId, (m) => ({ ...m, declaredStatus: declared, updatedAt: at }));
    if (state.status === 'archived') await this.setArchived(chatId, false);
    this.host.emitState(chatId);
  }

  /** A person's turn makes a standing report stale at once. */
  userTurnAccepted(chatId: string, state: ChatState): void {
    if (state.declaredStatus !== null) this.clearDeclared(chatId, state, false);
  }

  /**
   * A surface opened the chat: a standing report has been seen, so it stands no longer. Opening is
   * not activity, so the chat's time does not move.
   */
  reportSeen(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.declaredStatus === null) return;
    this.clearDeclared(chatId, state, true);
    this.host.emitState(chatId);
  }

  private clearDeclared(chatId: string, state: ChatState, withSummary: boolean): void {
    state.declaredStatus = null;
    if (withSummary) {
      state.statusKind = null;
      state.statusSummary = null;
    }
    this.host.metaStore.update(chatId, (m) => ({ ...m, declaredStatus: null }));
  }

  /** A chat that needs the user comes into the list, one-way. */
  unarchiveForNotify(chatId: string): void {
    if (this.host.chatState.get(chatId)?.status !== 'archived') return;
    void this.setArchived(chatId, false).catch((err: unknown) =>
      this.host.events.backgroundFailure(
        chatId,
        'failed to unarchive a chat that needs the user',
        err,
      ),
    );
  }

  private movePaths(): ChatMovePaths {
    const chatsRoot = dirname(dirname(this.host.metaStore.pathFor('_')));
    const patchHome = patchHomeOf(this.host.metaStore);
    return { chatsRoot, movedRoot: join(patchHome, 'moved') };
  }

  /**
   * The chat lives on another host now. Everything running for it stops and its runner is ended before its
   * directory is set aside, so a host that restarts part-way still holds the chat and is told to leave it again.
   * Works mid-turn: the move is the user's choice to leave, so the agent is ended outright rather than asked to
   * stop, and nothing more is said of the chat from here on (see `Daemon.opts.emit`).
   */
  async leaveChat(chatId: string): Promise<void> {
    if (!this.host.chatState.get(chatId)) return;
    this.movingOut.add(chatId);
    await this.host.sessionTurns.close(chatId, 'delete');
    await this.stopAllWork(chatId);
    await this.host.sessionTurns.endRunners(chatId);
    releaseComputer(this.host, chatId);
    this.host.chatLog.close(chatId);
    const keptAt = setAsideMovedChat(chatId, this.movePaths(), this.host.now());
    this.host.turnControl.forget(chatId);
    this.host.chatState.delete(chatId);
    this.host.contextCapture.forget(chatId);
    this.host.branches.forget(chatId);
    this.host.startup.hydratedFromDisk.delete(chatId);
    this.movingOut.delete(chatId);
    this.host.logger.info({ chatId, keptAt }, 'chat moved to another host; left here');
  }
}
