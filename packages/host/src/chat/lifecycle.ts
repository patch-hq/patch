import { randomUUID } from 'node:crypto';
import { isReservedSpecialThread, type ReminderEvery } from '@patch/wire';
import type { StopActor } from '../turnControl.js';
import type { BrowserService } from '../browserService.js';
import type { ChatState } from '../chatState.js';
import type { ChatMeta } from '../meta.js';
import type { WakeScheduler } from '../wake.js';
import type { WatchScheduler } from '../watch.js';
import { assertOrdinaryThread, ChatNotFoundError } from './errors.js';
import type { ChatHostCore } from './hostCore.js';
import { isAskingQuestion } from './hostFacts.js';
import type { ChatSnooze } from './snooze.js';

export function sameEvery(a: ReminderEvery | null, b: ReminderEvery | null): boolean {
  return a === b || (a !== null && b !== null && a.unit === b.unit && a.n === b.n);
}

export type StateChange = (state: ChatState, now: number) => Partial<ChatMeta> | null;

export interface LifecycleHost extends ChatHostCore {
  readonly snooze: ChatSnooze;
  readonly watch: Pick<WatchScheduler, 'list'>;
  readonly wake: Pick<WakeScheduler, 'peek'>;
  readonly browser: Pick<BrowserService, 'closeForChat'>;
  /** What stops when the chat is archived or deleted, in the order it must stop (after the turn itself). */
  readonly stoppers: ReadonlyArray<(chatId: string) => void | Promise<void>>;
  changeChat(chatId: string, change: StateChange, o?: { touch?: boolean; emit?: boolean }): boolean;
  stopChat(chatId: string, by: StopActor): Promise<void>;
  sendInput(req: {
    chatId: string;
    message: string;
    localId: string;
    origin: 'machine';
  }): Promise<void>;
  /** The ask the chat's goal was held on has been dealt with. */
  askResolved(chatId: string): void;
}

/** Where a chat sits (pinned, archived, hidden, deleted) and what it has declared to the user. */
export class ChatLifecycle {
  /** Chats a permission prompt took out of Hidden, to put back if nobody answers. */
  private readonly rehideOnExpiry = new Set<string>();
  private readonly questionPendingAtUserTurn = new Map<string, object>();

  constructor(private readonly host: LifecycleHost) {}

  async setPinned(chatId: string, pinned: boolean): Promise<void> {
    this.host.changeChat(chatId, (state, now) => {
      if (state.pinned === pinned) return null;
      state.pinned = pinned;
      state.pinnedAt = pinned ? now : null;
      return { pinned, pinnedAt: pinned ? now : null };
    });
  }

  /** A name that is only whitespace clears it. The summariser never overwrites a set name. */
  async setName(chatId: string, name: string | null): Promise<void> {
    if (!this.host.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    assertOrdinaryThread(chatId, 'setName', 'renamed');
    const trimmed = name === null || name.trim() === '' ? null : name.trim();
    this.host.changeChat(chatId, (state) => {
      if (state.name === trimmed) return null;
      state.name = trimmed;
      return { name: trimmed };
    });
  }

  async setReminder(
    chatId: string,
    reminder: string | null,
    every: ReminderEvery | null = null,
  ): Promise<void> {
    const cadence = reminder === null ? null : every;
    this.host.changeChat(chatId, (state, now) => {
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
    if (!this.host.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    if (!isReservedSpecialThread(chatId))
      throw new Error(`setDisabled: ${chatId} is not a special thread`);
    this.host.changeChat(chatId, (state) => {
      if (state.disabled === disabled) return null;
      state.disabled = disabled;
      return { disabled };
    });
  }

  /** Archived means stopped: status first, so anything racing the stop already sees it. */
  async setArchived(chatId: string, archived: boolean): Promise<void> {
    if (!this.host.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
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
      this.host.browser.closeForChat(chatId);
    } else {
      this.announceArchiveStopped(chatId);
    }
    this.host.emitState(chatId);
  }

  async setDeleted(chatId: string, deleted: boolean): Promise<void> {
    if (!this.moveTo(chatId, deleted ? 'deleted' : 'active', false)) return;
    if (deleted) {
      await this.stopAllWork(chatId);
      this.host.browser.closeForChat(chatId);
    }
    this.host.emitState(chatId);
  }

  private moveTo(chatId: string, desired: ChatState['status'], archived: boolean): boolean {
    return this.host.changeChat(
      chatId,
      (state, now) => {
        if (state.status === desired) return null;
        state.status = desired;
        state.archivedAt = archived ? now : null;
        return { status: desired, archivedAt: state.archivedAt };
      },
      { emit: false },
    );
  }

  /** A hidden chat is running, so only an active ordinary chat can be hidden. */
  async setHidden(chatId: string, hidden: boolean, opts: { byUser?: boolean } = {}): Promise<void> {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (hidden) assertOrdinaryThread(chatId, 'setHidden', 'hidden');
    if (hidden && state.status !== 'active') {
      throw new Error(
        `setHidden: only an active chat can be hidden (${chatId} is ${state.status})`,
      );
    }
    this.rehideOnExpiry.delete(chatId);
    this.host.changeChat(
      chatId,
      () => {
        if (state.hidden === hidden) return null;
        state.hidden = hidden;
        this.host.snooze.bumpForSectionMove(state);
        const notice = hidden ? 'hidden' : 'shown';
        state.hiddenNotice =
          state.hiddenNotice !== null && state.hiddenNotice !== notice ? null : notice;
        return { hidden, hiddenByUser: hidden && opts.byUser === true ? true : undefined };
      },
      { touch: false },
    );
  }

  async stopAllWork(chatId: string): Promise<void> {
    await this.host.stopChat(chatId, 'other');
    for (const stop of this.host.stoppers) await stop(chatId);
  }

  private workToStop(chatId: string): string[] {
    const lines: string[] = [];
    for (const rec of this.host.watch.list(chatId)) {
      if (rec.status === 'running') lines.push(`background task "${rec.description}"`);
    }
    if (this.host.wake.peek(chatId) !== null) lines.push('scheduled wake');
    for (const m of this.host.metaStore.list()) {
      if (m.subagent?.parentChatId === chatId && m.subagent.outcome === undefined) {
        lines.push(`subagent "${m.subagent.label}"`);
      }
    }
    return lines;
  }

  private announceArchiveStopped(chatId: string): void {
    const stopped = this.host.metaStore.read(chatId)?.archiveStopped;
    if (!stopped || stopped.length === 0) return;
    this.host.events.notice(
      chatId,
      `Chat was archived · stopped: ${stopped.join(', ')}. No results will arrive from these.`,
    );
  }

  /**
   * The agent declares what the chat is to the user: `question` when it is blocked on them,
   * `report` when it wants to be seen. It records the status, brings the chat out of Archived
   * and Hidden, and ends an until-complete snooze. It sends no notification.
   * `quietIfSnoozed`: a progress note that must not move or un-hide a snoozed chat.
   */
  async declareStatus(
    chatId: string,
    kind: 'question' | 'report',
    text: string,
    opts: { quietIfSnoozed?: boolean } = {},
  ): Promise<void> {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const quiet = opts.quietIfSnoozed === true && state.snoozedUntil !== null;
    const at = this.host.now();
    const declared = { kind, text, at };
    state.declaredStatus = declared;
    state.statusKind = kind;
    state.statusSummary = text;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      declaredStatus: declared,
      ...(quiet ? {} : { updatedAt: at }),
    }));
    if (quiet) {
      this.host.emitState(chatId);
      return;
    }
    const moved = state.status === 'archived' || state.hidden;
    if (state.status === 'archived') await this.setArchived(chatId, false);
    if (state.hidden) await this.setHidden(chatId, false);
    if (!moved) this.host.emitState(chatId);
    this.host.snooze.wakeIfUntilComplete(chatId);
  }

  /**
   * The action a `patch_ask_human` asked for has happened. The ask and the goal hold clear, and
   * the chat returns to the snooze the ask woke it from. `user` sends the agent a short turn;
   * `agent` saw it itself and is already running. Throws when nothing is outstanding.
   */
  async resolveAsk(chatId: string, by: 'user' | 'agent', rejected = false): Promise<void> {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    if (!isAskingQuestion(state) || state.declaredStatus === null) {
      throw new Error(`resolveAsk: ${chatId} is not waiting on an action`);
    }
    const task = state.declaredStatus.text;
    const restore = this.host.snooze.restoreTarget(chatId);
    this.host.askResolved(chatId);
    this.clearDeclared(chatId, state, true);
    this.host.emitState(chatId);
    if (by === 'user') {
      await this.host.sendInput({
        chatId,
        message: rejected
          ? `Rejected: ${task}`
          : `The user says they have done this: ${task}. Check it has taken effect, then continue.`,
        localId: randomUUID(),
        origin: 'machine',
      });
    }
    if (restore !== null) await this.host.snooze.resume(chatId, restore);
  }

  /** A person's turn puts the question aside until it settles; a report is stale at once. */
  userTurnAccepted(chatId: string, state: ChatState): void {
    const declared = state.declaredStatus;
    if (declared === null) return;
    if (declared.kind === 'question') this.questionPendingAtUserTurn.set(chatId, declared);
    else this.clearDeclared(chatId, state, false);
  }

  /** A person wrote: a prompt that un-hid the chat is no longer waiting to be re-hidden. */
  userSpoke(chatId: string): void {
    this.rehideOnExpiry.delete(chatId);
  }

  /** Settled turn after a user message: drop the question unless the agent re-declared it. */
  clearAnsweredQuestion(chatId: string): void {
    const pending = this.questionPendingAtUserTurn.get(chatId);
    if (pending === undefined) return;
    this.questionPendingAtUserTurn.delete(chatId);
    const state = this.host.chatState.get(chatId);
    if (!state || state.declaredStatus !== pending) return;
    this.clearDeclared(chatId, state, true);
    this.host.snooze.resumeAfterAnswer(chatId);
  }

  private clearDeclared(chatId: string, state: ChatState, withSummary: boolean): void {
    state.declaredStatus = null;
    if (withSummary) {
      state.statusKind = null;
      state.statusSummary = null;
    }
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      declaredStatus: null,
      updatedAt: this.host.now(),
    }));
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

  /** A request is about to wait on the user: out of Archived and Hidden, and back to Hidden if it runs out unseen. */
  surfaceForPrompt(chatId: string): void {
    this.unarchiveForNotify(chatId);
    if (!this.host.chatState.get(chatId)?.hidden) return;
    void this.setHidden(chatId, false).catch((err: unknown) =>
      this.host.events.backgroundFailure(
        chatId,
        'failed to unhide a chat that is awaiting permission',
        err,
      ),
    );
    this.rehideOnExpiry.add(chatId);
  }

  /** The prompt that took the chat out of Hidden was answered or ran out, and nothing else is waiting. */
  promptEnded(chatId: string): void {
    if (!this.rehideOnExpiry.has(chatId)) return;
    const state = this.host.chatState.get(chatId);
    if (!state || state.hidden || state.status !== 'active') {
      this.rehideOnExpiry.delete(chatId);
      return;
    }
    void this.setHidden(chatId, true).catch((err: unknown) =>
      this.host.events.backgroundFailure(
        chatId,
        'failed to re-hide a chat whose prompt expired',
        err,
      ),
    );
  }
}
