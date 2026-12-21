import { SNOOZE_UNTIL_COMPLETE, openSnoozeRecord, type SnoozeEndCause } from '@patch/wire';
import type { ChatPart } from './context.js';
import { assertOrdinaryThread } from './errors.js';
import { SnoozeClock } from './snoozeClock.js';
import { SnoozeRecords } from './snoozeRecords.js';

export type SnoozeHost = ChatPart<'chatLog' | 'sessionTurns' | 'stateEvent'>;

/**
 * Snooze (spec/04 § Snooze): `snoozedUntil` is an absolute epoch ms and the only thing that ends it, other
 * than the user. Orthogonal to status: the chat keeps running, only where it is listed changes.
 */
export class ChatSnooze {
  readonly records: SnoozeRecords;
  private readonly clock: SnoozeClock;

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

  /** `null` unsnoozes. A time in the past throws rather than being rounded up, and so does the retired until-done sentinel. */
  async set(chatId: string, until: number | null, opts: { setId?: string } = {}): Promise<void> {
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
    if (until === SNOOZE_UNTIL_COMPLETE) {
      throw new Error('setSnoozed: snoozing until done is no longer supported; pick a time');
    }
    if (state.snoozedUntil === until) {
      this.host.emitState(chatId);
      return;
    }
    const open = openSnoozeRecord(state.snoozeRecords);
    if (open) this.records.retarget(chatId, state, open, until);
    else {
      this.records.clearBack(chatId);
      this.records.open(chatId, state, until, opts);
    }
    state.snoozedUntil = until;
    this.bumpForSectionMove(state);
    this.records.persist(chatId, state);
    this.clock.set(chatId, until);
    void this.host.sessionTurns.closeWhenIdle(chatId, 'snooze');
    this.host.emitState(chatId);
  }

  /**
   * A snooze that outlasts a restart: its wake is set again, or it ends if its time went by. One from
   * before snooze was a timer only (until done) ends here too, since nothing would ever end it.
   */
  rearm(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    if (state.snoozedUntil === SNOOZE_UNTIL_COMPLETE) this.end(chatId, 'done');
    else if (state.snoozedUntil <= this.host.now()) this.end(chatId, 'time');
    else this.clock.set(chatId, state.snoozedUntil);
  }

  /** Called on every state emit: notes the turn finishing or failing for the Back state. */
  evaluate(chatId: string): void {
    this.records.follow(chatId);
  }

  end(chatId: string, cause: SnoozeEndCause): void {
    const state = this.host.chatState.get(chatId);
    if (!state || state.snoozedUntil === null) return;
    const endedAt = Math.min(this.host.now(), state.snoozedUntil);
    this.clock.clear(chatId);
    this.records.close(chatId, state, endedAt, cause);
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
}
