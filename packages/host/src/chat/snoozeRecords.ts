import {
  MAX_SNOOZE_RECORDS,
  backRecord,
  backSetToClear,
  deriveSnoozeOutcome,
  openSnoozeRecord,
  type SnoozeEndCause,
  type SnoozeRecord,
} from '@patch/wire';
import type { ChatState } from '../chatState.js';
import type { ChatPart } from './context.js';

export type SnoozeRecordsHost = ChatPart<'chatLog' | 'stateEvent'>;

/** What each snooze was and what happened in it: opened with the snooze, followed while it lasts, closed with the outcome the Back state reports. */
export class SnoozeRecords {
  constructor(private readonly host: SnoozeRecordsHost) {}

  /** The one writer of the snooze fields in meta. */
  persist(chatId: string, state: ChatState): void {
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      snoozedUntil: state.snoozedUntil,
      snoozeRecords: state.snoozeRecords,
      updatedAt: m.updatedAt,
    }));
  }

  open(
    chatId: string,
    state: ChatState,
    until: number,
    opts: { setId?: string; waitForSet?: boolean },
  ): void {
    const now = this.host.now();
    const record: SnoozeRecord = {
      setId: opts.setId ?? `set-${chatId}-${now}`,
      startedAt: now,
      startSeq: this.host.chatLog.recordedHighWater(chatId),
      until,
      endedAt: null,
      outcome: { kind: 'none' },
      ...(opts.waitForSet === true ? { waitForSet: true } : {}),
      backCleared: false,
    };
    state.snoozeRecords = [...state.snoozeRecords, record].slice(-MAX_SNOOZE_RECORDS);
    this.noteActivity(chatId);
  }

  /** A re-snooze moves the open record's time. */
  retarget(chatId: string, state: ChatState, open: SnoozeRecord, until: number): void {
    this.replaceLast(chatId, state, { ...open, until });
  }

  /** Close the open record, fixing the outcome from where the chat is now. */
  close(chatId: string, state: ChatState, endedAt: number, cause: SnoozeEndCause): void {
    const open = openSnoozeRecord(state.snoozeRecords);
    if (!open) return;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      snoozeActivity: undefined,
      updatedAt: m.updatedAt,
    }));
    this.replaceLast(chatId, state, {
      ...open,
      endedAt,
      endSeq: this.host.chatLog.recordedHighWater(chatId),
      endCause: cause,
      backCleared: cause === 'user',
      outcome: deriveSnoozeOutcome({
        activity: this.host.stateEvent.aggregateActivity(chatId),
        finishedAt: open.finishedAt,
        erroredAt: open.erroredAt,
        error: open.error,
        now: endedAt,
      }),
    });
  }

  /** A turn finishing or an error is noted so the Back state can say so. */
  follow(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    const open = state ? openSnoozeRecord(state.snoozeRecords) : null;
    if (!state || !open) return;
    const now = this.host.now();
    const prev = this.host.metaStore.read(chatId)?.snoozeActivity;
    const activity = this.noteActivity(chatId);
    const next: SnoozeRecord = { ...open };
    if (prev === 'running' && activity === 'idle') next.finishedAt = now;
    if (activity === 'errored' && prev !== 'errored') next.erroredAt = now;
    if (activity === 'errored' && state.lastError) {
      next.error = { code: state.lastError.code, message: state.lastError.message };
    }
    if (
      next.finishedAt !== open.finishedAt ||
      next.erroredAt !== open.erroredAt ||
      next.error?.message !== open.error?.message
    ) {
      this.replaceLast(chatId, state, next);
    }
  }

  /** What the chat was doing at the last look, kept in meta so a restart does not lose the edge a turn finishing makes. */
  private noteActivity(chatId: string) {
    const activity = this.host.stateEvent.aggregateActivity(chatId);
    if (this.host.metaStore.read(chatId)?.snoozeActivity !== activity) {
      this.host.metaStore.update(chatId, (m) => ({
        ...m,
        snoozeActivity: activity,
        updatedAt: m.updatedAt,
      }));
    }
    return activity;
  }

  /** The first interaction with any chat of a set that came back clears the whole set's Back state. */
  clearBack(chatId: string): void {
    if (backRecord(this.host.chatState.get(chatId)?.snoozeRecords) === null) return;
    const ids = backSetToClear(
      this.host.chatState.list().map((c) => ({ chatId: c.chatId, snoozeRecords: c.snoozeRecords })),
      chatId,
    );
    for (const id of ids) {
      const state = this.host.chatState.get(id);
      const last = state?.snoozeRecords[state.snoozeRecords.length - 1];
      if (!state || !last) continue;
      this.replaceLast(id, state, { ...last, backCleared: true });
      this.host.emitState(id);
    }
  }

  private replaceLast(chatId: string, state: ChatState, next: SnoozeRecord): void {
    if (state.snoozeRecords.length === 0) return;
    state.snoozeRecords = [...state.snoozeRecords.slice(0, -1), next];
    this.persist(chatId, state);
  }
}
