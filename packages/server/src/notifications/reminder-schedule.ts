// Which chats that need the user have been pushed to, and when. The rows live in the account database, so a
// restart or a deploy keeps them. The reminder interval is fixed, so the chat pushed longest ago is always the
// next one due: the rows are kept in that order and one timer waits on the first.

import type { Logger } from 'pino';
import type { Database } from '../db/database.js';
import { NEEDS_YOU, type StoredReminder } from './needs-you-ops.js';

export interface Told {
  chatId: string;
  /** The open asks the user was told about. */
  asks: string[];
  /** When the chat was last pushed to; null once the user has seen it, so it is not reminded. */
  pushedAt: number | null;
}

const PAGE = 500;

export interface ReminderScheduleDeps {
  db: Database;
  logger: Pick<Logger, 'error'>;
  now: () => number;
  /** The wait between reminders; null is off. */
  intervalMs: () => number | null;
  /** The chat is due its reminder; it must have been moved on or dropped when this resolves. */
  due: (chatId: string) => Promise<void>;
}

export class ReminderSchedule {
  private readonly held = new Map<string, Told>();
  /** The chats to remind, each with when it was pushed, oldest first. */
  private readonly queue = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly deps: ReminderScheduleDeps) {}

  /** Reads what the database holds. A row that cannot be read is dropped, so its chat is told afresh. */
  async load(): Promise<void> {
    const rows: Told[] = [];
    for (let after = ''; ; ) {
      const page = JSON.parse(
        await this.deps.db.read(NEEDS_YOU.page, { after, limit: PAGE }),
      ) as StoredReminder[];
      for (const row of page) {
        try {
          rows.push({ ...row, asks: JSON.parse(row.asks) as string[] });
        } catch (err) {
          this.deps.logger.error(
            { chatId: row.chatId, err: (err as Error).message },
            'needs-you: an unreadable row was dropped',
          );
          this.saved(this.deps.db.write(NEEDS_YOU.remove, { chatId: row.chatId }));
        }
      }
      if (page.length < PAGE) break;
      after = page.at(-1)!.chatId;
    }
    rows.sort((a, b) => (a.pushedAt ?? 0) - (b.pushedAt ?? 0));
    for (const row of rows) this.hold(row);
    this.arm();
  }

  get(chatId: string): Told | undefined {
    return this.held.get(chatId);
  }

  chatIds(): string[] {
    return [...this.held.keys()];
  }

  put(told: Told): void {
    this.hold(told);
    this.saved(this.deps.db.write(NEEDS_YOU.put, { ...told, asks: JSON.stringify(told.asks) }));
    this.arm();
  }

  drop(chatId: string): void {
    if (!this.held.delete(chatId)) return;
    this.queue.delete(chatId);
    this.saved(this.deps.db.write(NEEDS_YOU.remove, { chatId }));
    this.arm();
  }

  /** The interval changed: the wait is counted from each push again. */
  rearm(): void {
    this.arm();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** A write that fails leaves the memory right and the table stale: after a restart that chat is told afresh. */
  private saved(write: Promise<unknown>): void {
    write.catch((err: unknown) => {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: could not save a row');
    });
  }

  private hold(told: Told): void {
    this.held.set(told.chatId, told);
    if (told.pushedAt === null) {
      this.queue.delete(told.chatId);
    } else if (this.queue.get(told.chatId) !== told.pushedAt) {
      this.queue.delete(told.chatId);
      this.queue.set(told.chatId, told.pushedAt);
    }
  }

  private arm(): void {
    clearTimeout(this.timer);
    const interval = this.deps.intervalMs();
    const first = this.queue.entries().next();
    if (this.closed || interval === null || first.done) return;
    const [chatId, pushedAt] = first.value;
    const wait = Math.max(0, pushedAt + interval - this.deps.now());
    this.timer = setTimeout(() => void this.fire(chatId), wait);
    this.timer.unref();
  }

  private async fire(chatId: string): Promise<void> {
    try {
      await this.deps.due(chatId);
    } catch (err) {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: a reminder failed');
      this.drop(chatId);
    }
    this.arm();
  }
}
