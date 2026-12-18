// When each chat that needs the user is next reminded. The rows live in the account database, so a restart or
// a deploy keeps them; one timer serves every chat, set for whichever is due first.

import type { Logger } from 'pino';
import type { Database } from '../db/database.js';
import { NEEDS_YOU } from './needs-you-ops.js';

export interface Reminder {
  chatId: string;
  /** The open asks the chat's last push told the user about. */
  asks: string[];
  /** How many reminders have gone since the user was last told afresh or looked. */
  step: number;
  dueAt: number;
}

const PAGE = 500;

export interface ReminderScheduleDeps {
  db: Database;
  logger: Pick<Logger, 'error'>;
  now: () => number;
  /** Everything due at once; each must have been moved on or dropped when this resolves. */
  due: (reminders: Reminder[]) => Promise<void>;
}

export class ReminderSchedule {
  private readonly held = new Map<string, Reminder>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly deps: ReminderScheduleDeps) {}

  /** Reads what the database holds. A row that cannot be read is dropped, so its chat is told afresh. */
  async load(): Promise<void> {
    for (let after = ''; ; ) {
      const page = JSON.parse(await this.deps.db.read(NEEDS_YOU.page, { after, limit: PAGE })) as {
        chatId: string;
        asks: string;
        step: number;
        dueAt: number;
      }[];
      for (const row of page) {
        try {
          this.held.set(row.chatId, { ...row, asks: JSON.parse(row.asks) as string[] });
        } catch (err) {
          this.deps.logger.error(
            { chatId: row.chatId, err: (err as Error).message },
            'needs-you: an unreadable reminder was dropped',
          );
          this.saved(this.deps.db.write(NEEDS_YOU.remove, { chatId: row.chatId }));
        }
      }
      if (page.length < PAGE) break;
      after = page.at(-1)!.chatId;
    }
    this.arm();
  }

  get(chatId: string): Reminder | undefined {
    return this.held.get(chatId);
  }

  put(reminder: Reminder): void {
    this.held.set(reminder.chatId, reminder);
    this.saved(
      this.deps.db.write(NEEDS_YOU.put, { ...reminder, asks: JSON.stringify(reminder.asks) }),
    );
    this.arm();
  }

  drop(chatId: string): void {
    if (!this.held.delete(chatId)) return;
    this.saved(this.deps.db.write(NEEDS_YOU.remove, { chatId }));
    this.arm();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** A write that fails leaves the memory right and the table stale: after a restart that chat is told afresh. */
  private saved(write: Promise<unknown>): void {
    write.catch((err: unknown) => {
      this.deps.logger.error(
        { err: (err as Error).message },
        'needs-you: could not save a reminder',
      );
    });
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (this.closed || this.held.size === 0) return;
    const first = Math.min(...[...this.held.values()].map((r) => r.dueAt));
    this.timer = setTimeout(() => void this.fire(), Math.max(0, first - this.deps.now()));
    this.timer.unref();
  }

  private async fire(): Promise<void> {
    const at = this.deps.now();
    const due = [...this.held.values()].filter((r) => r.dueAt <= at);
    try {
      await this.deps.due(due);
    } catch (err) {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: reminders failed');
    }
    this.arm();
  }
}
