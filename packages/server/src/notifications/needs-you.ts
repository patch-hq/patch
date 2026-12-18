// A chat that needs the user (spec/09 § Waiting on you). The server's own status, `waiting_for_user`, is the one
// fact: an approval, a question, a hand-off, an open decision card, a declared question and a goal that needs the
// user all arrive as it. This pushes when a chat comes to need the user or gains a new ask, whatever the chat's
// snooze, and again at growing gaps until it is dealt with. A chat the user opens starts the gaps again.

import type { Logger } from 'pino';
import { isReservedSpecialThread, type NotifyEvent, type WireEvent } from '@patch/wire';
import type { ChatState } from '../chat-state.js';
import type { ChatSummary } from '../chat-summary.js';
import type { Database } from '../db/database.js';
import { openAsks, type Ask } from './ask-line.js';
import { ReminderSchedule, type Reminder } from './reminder-schedule.js';
import type { NotificationRouter } from './router.js';

const MINUTE = 60_000;

/** The wait before each reminder; the last gap repeats until the chat is dealt with. */
export const NEEDS_YOU_GAPS_MS: readonly number[] = [
  15 * MINUTE,
  60 * MINUTE,
  240 * MINUTE,
  1440 * MINUTE,
];

export interface NeedsYouDeps {
  db: Database;
  chats: Pick<ChatState, 'held'>;
  router: Pick<NotificationRouter, 'route'>;
  /** The requests a chat's turn is parked on. */
  openRequests: (chatId: string, row: ChatSummary) => Promise<WireEvent[]>;
  /** Puts the first push of an ask on the bell. */
  bell: (event: NotifyEvent) => void;
  logger: Pick<Logger, 'warn' | 'error'>;
  now: () => number;
  gapsMs?: readonly number[];
}

export class NeedsYouNotifier {
  private readonly schedule: ReminderSchedule;
  private readonly gaps: readonly number[];
  /** One thing at a time, so a chat's frames are dealt with in the order they came. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: NeedsYouDeps) {
    this.gaps = deps.gapsMs ?? NEEDS_YOU_GAPS_MS;
    this.schedule = new ReminderSchedule({
      db: deps.db,
      logger: deps.logger,
      now: deps.now,
      due: (due) => this.queued(() => this.remind(due)),
    });
  }

  /** Reads the saved reminders ahead of the first frame, so a chat already told is not told again. */
  start(): void {
    void this.queued(() => this.schedule.load());
  }

  close(): void {
    this.schedule.close();
  }

  /** The chat frames the server has applied: each says whether its chat needs the user now. */
  observe(event: WireEvent): void {
    if (event.type === 'chat.state') void this.queued(() => this.settle(event.chatId));
  }

  /** A surface opened the chat: the user has seen what it asks, so the gaps start over. */
  opened(chatId: string): void {
    void this.queued(async () => {
      const held = this.schedule.get(chatId);
      if (held) this.schedule.put({ ...held, step: 0, dueAt: this.dueAfter(0) });
    });
  }

  private queued(task: () => Promise<void>): Promise<void> {
    this.tail = this.tail.then(task).catch((err: unknown) => {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: failed');
    });
    return this.tail;
  }

  private dueAfter(step: number): number {
    return this.deps.now() + this.gaps[Math.min(step, this.gaps.length - 1)]!;
  }

  private needsUser(row: ChatSummary): boolean {
    return (
      row.chatStatus?.state === 'waiting_for_user' &&
      row.status === 'active' &&
      !isReservedSpecialThread(row.chatId)
    );
  }

  private async settle(chatId: string): Promise<void> {
    const row = this.deps.chats.held(chatId);
    if (!row || row.chatStatus?.away !== undefined) return;
    if (!this.needsUser(row)) return this.schedule.drop(chatId);
    const asks = openAsks(row, await this.deps.openRequests(chatId, row));
    if (asks.length === 0) {
      this.deps.logger.error({ chatId }, 'needs-you: waiting for the user with nothing asked');
      return;
    }
    const held = this.schedule.get(chatId);
    const fresh = asks.find((a) => !held?.asks.includes(a.key));
    const keys = asks.map((a) => a.key);
    if (fresh) {
      this.push(row, asks, fresh, true);
      this.schedule.put({ chatId, asks: keys, step: 0, dueAt: this.dueAfter(0) });
    } else if (held && held.asks.length !== keys.length) {
      this.schedule.put({ ...held, asks: keys });
    }
  }

  private async remind(due: Reminder[]): Promise<void> {
    for (const reminder of due) {
      const row = this.deps.chats.held(reminder.chatId);
      const away = row?.chatStatus?.away !== undefined;
      if (!row || (!away && !this.needsUser(row))) {
        this.schedule.drop(reminder.chatId);
        continue;
      }
      const step = reminder.step + 1;
      this.schedule.put({ ...reminder, step, dueAt: this.dueAfter(step) });
      if (away) continue;
      const asks = openAsks(row, await this.deps.openRequests(row.chatId, row));
      if (asks[0]) this.push(row, asks, asks[0], false);
    }
  }

  private push(row: ChatSummary, asks: Ask[], lead: Ask, first: boolean): void {
    const name = row.name ?? row.preview ?? 'unnamed chat';
    const more = asks.length > 1 ? ` and ${asks.length - 1} more` : '';
    const event: NotifyEvent = {
      type: 'notify',
      chatId: row.chatId,
      kind: 'ask',
      priority: 'normal',
      needsYou: true,
      message: `${name}: ${lead.line}${more}`,
      ...(lead.actions ? { actions: lead.actions } : {}),
    };
    if (first) this.deps.bell(event);
    this.deps.router.route(event).catch((err: unknown) => {
      this.deps.logger.warn(
        { chatId: row.chatId, err: (err as Error).message },
        'needs-you: push failed',
      );
    });
  }
}
