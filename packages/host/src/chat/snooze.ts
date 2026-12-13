import { SNOOZE_UNTIL_COMPLETE, openSnoozeRecord } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import type { ChatPart } from './context.js';
import { assertOrdinaryThread } from './errors.js';
import { SnoozeClock } from './snoozeClock.js';
import { SnoozeRecords } from './snoozeRecords.js';

export type SnoozeHost = ChatPart<'chatLog' | 'pending' | 'sessionTurns' | 'stateEvent' | 'events'>;

/** Why a snooze ended: the person, an agent (a message into the chat, an urgent notification), its time, its work being done, or the chat stopping and needing a person. */
export type SnoozeEnd = 'user' | 'time' | 'done' | 'attention';

/**
 * Snooze (spec/04 § Snooze): `snoozedUntil` is an absolute epoch ms, or SNOOZE_UNTIL_COMPLETE, which
 * ends when `PendingWork.holds` says the chat has nothing left to wait for. Orthogonal to status:
 * the chat keeps running, only where it is listed changes. A chat that gets stuck (a failed turn, a wait for
 * credit) leaves its snooze at once and says why in the chat. One that asks or reports is shown by its state frame
 * (`snoozeShown`) and stays snoozed.
 */
export class ChatSnooze {
  readonly records: SnoozeRecords;
  private readonly clock: SnoozeClock;
  /** The chats snoozed until done together, per project snooze, so a member's emit never scans every chat. */
  private readonly sets = new Map<string, Set<string>>();

  constructor(private readonly host: SnoozeHost) {
    this.records = new SnoozeRecords(host);
    this.clock = new SnoozeClock(
      () => host.now(),
      (chatId) => this.end(chatId, 'time'),
    );
  }

  dispose(): void {
    this.clock.dispose();
  }

  clearBack(chatId: string): void {
    this.records.clearBack(chatId);
  }

  /** `null` unsnoozes. A time in the past throws rather than being rounded up, and so does an until-done snooze with nothing to wait for. */
  async set(
    chatId: string,
    until: number | null,
    opts: { setId?: string; waitForSet?: boolean } = {},
  ): Promise<void> {
    const state = this.host.chatState.require(chatId);
    assertOrdinaryThread(chatId, 'setSnoozed', 'snoozed');
    if (until === null) {
      this.end(chatId, 'user');
      return;
    }
    const now = this.host.now();
    if (until <= now) {
      throw new Error(`setSnoozed: snoozedUntil ${until} is in the past (now ${now})`);
    }
    if (opts.waitForSet === true && (until !== SNOOZE_UNTIL_COMPLETE || !opts.setId)) {
      throw new Error('setSnoozed: waitForSet needs an until-complete snooze with a setId');
    }
    if (until === SNOOZE_UNTIL_COMPLETE && !this.holdsSomething(chatId, opts)) {
      throw new Error(
        `setSnoozed: ${chatId} has nothing to wait for (no running turn, goal or agent), so it was not snoozed`,
      );
    }
    if (state.snoozedUntil === until) {
      this.host.emitState(chatId);
      return;
    }
    this.leaveSet(state);
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open) this.records.retarget(chatId, state, open, until);
    else {
      this.records.clearBack(chatId);
      this.records.open(chatId, state, until, opts);
    }
    this.apply(chatId, state, until);
    this.host.emitState(chatId);
  }

  /** A snooze that outlasts a restart: its wake is set again, or it ends if its time went by. */
  rearm(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    if (state.snoozedUntil !== SNOOZE_UNTIL_COMPLETE && state.snoozedUntil <= this.host.now()) {
      this.end(chatId, 'time');
      return;
    }
    this.arm(chatId, state);
  }

  /** Called on every state emit: follows the record, and ends an until-done snooze whose work is done. O(1) while the chat holds anything. */
  evaluate(chatId: string): void {
    this.records.follow(chatId);
    const state = this.host.chatState.get(chatId);
    const why = state?.snoozedUntil != null ? this.host.stateEvent.attention(chatId) : null;
    if (why !== null) {
      this.end(chatId, 'attention');
      const text = `Snooze ended: ${why}.`;
      this.host.events.notice(chatId, text, { type: 'notice', text });
      return;
    }
    if (state?.snoozedUntil !== SNOOZE_UNTIL_COMPLETE || this.host.pending.holds(chatId)) return;
    const members = this.members(state);
    for (const id of members) if (this.host.pending.holds(id)) return;
    for (const id of [...members]) this.end(id, 'done');
  }

  end(chatId: string, cause: SnoozeEnd): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    const endedAt = Math.min(this.host.now(), state.snoozedUntil);
    this.leaveSet(state);
    this.clock.clear(chatId);
    this.records.close(chatId, state, endedAt, cause === 'user');
    state.snoozedUntil = null;
    // A chat whose snooze ran out returns exactly as it left; one the person pulled out moves.
    if (cause === 'user') this.bumpForSectionMove(state);
    this.records.persist(chatId, state);
    this.host.logger.info({ chatId, cause }, 'snooze ended: chat returned to the active list');
    this.host.emitState(chatId);
  }

  /**
   * Hide and snooze change what a surface shows, so `lastUpdated` must move without counting as
   * activity. Strictly increasing, so two changes in one millisecond still order.
   */
  bumpForSectionMove(state: { lastUpdated: number }): void {
    state.lastUpdated = Math.max(this.host.now(), state.lastUpdated + 1);
  }

  /** What the snooze waits on: the chat's own work, or any other member's when it joins a project snooze. */
  private holdsSomething(chatId: string, opts: { setId?: string; waitForSet?: boolean }): boolean {
    if (this.host.pending.holds(chatId)) return true;
    const others = opts.waitForSet === true ? this.sets.get(opts.setId!) : undefined;
    return others !== undefined && [...others].some((id) => id !== chatId);
  }

  private apply(chatId: string, state: ChatState, until: number): void {
    state.snoozedUntil = until;
    this.bumpForSectionMove(state);
    this.records.persist(chatId, state);
    this.arm(chatId, state);
    void this.host.sessionTurns.closeWhenIdle(chatId, 'snooze');
  }

  /** What watches for the end: the clock for a time, the project set for an until-done snooze. */
  private arm(chatId: string, state: ChatState): void {
    if (state.snoozedUntil !== SNOOZE_UNTIL_COMPLETE) {
      this.clock.set(chatId, state.snoozedUntil!);
      return;
    }
    this.clock.clear(chatId);
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open?.waitForSet === true) this.joinSet(open.setId, chatId);
  }

  /** The chats an until-done snooze of this chat waits with: its project set, or itself. */
  private members(state: ChatState): ReadonlySet<string> {
    const open = openSnoozeRecord(state.snoozeRecords);
    return (
      (open?.waitForSet === true ? this.sets.get(open.setId) : undefined) ?? new Set([state.chatId])
    );
  }

  private joinSet(setId: string, chatId: string): void {
    const members = this.sets.get(setId) ?? new Set<string>();
    members.add(chatId);
    this.sets.set(setId, members);
  }

  private leaveSet(state: ChatState): void {
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open?.waitForSet !== true) return;
    const members = this.sets.get(open.setId);
    members?.delete(state.chatId);
    if (members?.size === 0) this.sets.delete(open.setId);
  }
}
