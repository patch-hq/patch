// A chat that needs the user (spec/09 § Waiting on you). The server's own status, `waiting_for_user`, is the one
// fact: an approval, a question, a hand-off and an open card all arrive as it. This pushes when a chat comes to
// need the user or gains a new ask, then again at the interval the user set until the user opens the chat or it
// stops waiting. A snoozed chat is never pushed to; when its snooze ends its next frame finds the asks fresh.

import type { Logger } from 'pino';
import {
  isReservedSpecialThread,
  markHidden,
  stripMarkdown,
  type ChatPermissionResponseEvent,
  type ChatSummary,
  type NotifyActions,
  type NotifyEvent,
  type WaitingAsk,
  type WireEvent,
} from '@patch/wire';
import type { ChatState } from '../chat-state.js';
import type { Database } from '../db/database.js';
import { openAsks, type Ask } from './ask-line.js';
import { ReminderSchedule } from './reminder-schedule.js';
import type { NotificationRouter } from './router.js';

export interface NeedsYouDeps {
  db: Database;
  chats: Pick<ChatState, 'held'>;
  router: Pick<NotificationRouter, 'route'>;
  /** The requests a chat's turn is parked on. */
  openRequests: (chatId: string, row: ChatSummary) => Promise<WireEvent[]>;
  /** Puts the first push of an ask on the bell. */
  bell: (event: NotifyEvent) => void;
  isSnoozed: (row: ChatSummary) => boolean;
  /** The user's reminder interval in minutes; 0 is off. */
  reminderMinutes: () => number;
  logger: Pick<Logger, 'warn' | 'error'>;
  now: () => number;
}

const MAX_NAME_CHARS = 40;

/** The chat's name as it stands before an ask: short, so the ask is what shows. An agent may have chosen it. */
function shownName(row: ChatSummary): string {
  const name = [...stripMarkdown(markHidden(row.name ?? row.preview ?? 'unnamed chat'))];
  if (name.length <= MAX_NAME_CHARS) return name.join('');
  return `${name.slice(0, MAX_NAME_CHARS).join('').trimEnd()}…`;
}

const noticeOf = (row: ChatSummary, line: string, first: boolean): string =>
  `${shownName(row)}${first ? '' : ' still'} needs you: ${line}`;

/**
 * The answers `ask` may be given beside `notice`, the words said of it. An approval counts only on words that say
 * all of the request, so the chat's name must not change how it reads.
 */
function answersFor(ask: Ask, notice: string): { actions?: NotifyActions } {
  const altered = ask.actions?.kind === 'permission' && stripMarkdown(notice) !== notice;
  return ask.actions && !altered ? { actions: ask.actions } : {};
}

/**
 * Whether an approval given from a notification may count. Anyone who has a phone's push token can send it one, so
 * its words have to be what this server says of that request, with buttons that give that answer.
 */
export function noticeAllows(
  notice: string,
  { requestId, decision }: Pick<ChatPermissionResponseEvent, 'requestId' | 'decision'>,
  row: ChatSummary,
  requests: readonly WireEvent[],
): boolean {
  const ask = openAsks(row, requests).find((a) => a.actions?.requestId === requestId);
  const kind = decision === 'approve_with_edits' ? 'question' : 'permission';
  if (ask?.actions?.kind !== kind) return false;
  const said = notice.replace(/, and \d+ more$/, '');
  return [true, false].some((first) => said === stripMarkdown(noticeOf(row, ask.line, first)));
}

export class NeedsYouNotifier {
  private readonly schedule: ReminderSchedule;
  /** One thing at a time, so a chat's frames are dealt with in the order they came. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: NeedsYouDeps) {
    this.schedule = new ReminderSchedule({
      db: deps.db,
      logger: deps.logger,
      now: deps.now,
      intervalMs: () => {
        const minutes = deps.reminderMinutes();
        return minutes > 0 ? minutes * 60_000 : null;
      },
      due: (chatId) => this.queued(() => this.remind(chatId)),
    });
  }

  /** Reads the saved rows ahead of the first frame, so a chat already told is not told again. */
  start(): void {
    void this.queued(() => this.schedule.load());
  }

  close(): void {
    this.schedule.close();
  }

  /** What each chat that needs the user is asking first, in the words an answer given outside the chat goes with. */
  async waitingAsks(): Promise<WaitingAsk[]> {
    const asks = await Promise.all(
      this.schedule.chatIds().map(async (chatId): Promise<WaitingAsk[]> => {
        const row = this.deps.chats.held(chatId);
        if (!this.waiting(row)) return [];
        const [ask] = openAsks(row, await this.deps.openRequests(chatId, row));
        if (ask === undefined) return [];
        const notice = noticeOf(row, ask.line, true);
        return [{ chatId, line: ask.line, notice, ...answersFor(ask, notice) }];
      }),
    );
    return asks.flat();
  }

  /** The chat frames the server has applied: each says whether its chat needs the user now. */
  observe(event: WireEvent): void {
    if (event.type === 'chat.state') void this.queued(() => this.settle(event.chatId));
  }

  /** A surface has the chat open: the user has seen what it asks, so it is not reminded. */
  opened(chatId: string): void {
    void this.queued(async () => {
      const told = this.schedule.get(chatId);
      if (told) this.schedule.put({ ...told, pushedAt: null });
    });
  }

  /** The user changed the interval. */
  reminderChanged(): void {
    this.schedule.rearm();
  }

  private queued(task: () => Promise<void>): Promise<void> {
    this.tail = this.tail.then(task).catch((err: unknown) => {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: failed');
    });
    return this.tail;
  }

  private waiting(row: ChatSummary | undefined): row is ChatSummary {
    return (
      row !== undefined &&
      row.chatStatus?.state === 'waiting_for_user' &&
      row.status === 'active' &&
      !isReservedSpecialThread(row.chatId) &&
      !this.deps.isSnoozed(row)
    );
  }

  private async settle(chatId: string): Promise<void> {
    const row = this.deps.chats.held(chatId);
    if (row?.chatStatus?.away !== undefined) return;
    if (!this.waiting(row)) return this.schedule.drop(chatId);
    const requests = await this.deps.openRequests(chatId, row);
    // The chat can be answered while its requests are read: judge it as it is now, not as it was.
    const now = this.deps.chats.held(chatId);
    if (!this.waiting(now)) return this.schedule.drop(chatId);
    const asks = openAsks(now, requests);
    if (asks.length === 0) {
      this.deps.logger.error({ chatId }, 'needs-you: waiting for the user with nothing asked');
      return;
    }
    const told = this.schedule.get(chatId);
    const keys = asks.map((a) => a.key);
    const fresh = asks.find((a) => !told?.asks.includes(a.key));
    if (fresh) {
      this.push(now, asks, fresh, true);
      this.schedule.put({ chatId, asks: keys, pushedAt: this.deps.now() });
    } else if (told && told.asks.length !== keys.length) {
      this.schedule.put({ ...told, asks: keys });
    }
  }

  private async remind(chatId: string): Promise<void> {
    const row = this.deps.chats.held(chatId);
    if (!this.waiting(row)) return this.schedule.drop(chatId);
    const asks = openAsks(row, await this.deps.openRequests(chatId, row));
    if (asks[0] === undefined) return this.schedule.drop(chatId);
    this.schedule.put({ chatId, asks: asks.map((a) => a.key), pushedAt: this.deps.now() });
    this.push(row, asks, asks[0], false);
  }

  private push(row: ChatSummary, asks: Ask[], lead: Ask, first: boolean): void {
    const more = asks.length > 1 ? `, and ${asks.length - 1} more` : '';
    const message = `${noticeOf(row, lead.line, first)}${more}`;
    const event: NotifyEvent = {
      type: 'notify',
      chatId: row.chatId,
      kind: 'ask',
      priority: 'normal',
      needsYou: true,
      message,
      ...answersFor(lead, message),
      ...(lead.cardId ? { cardId: lead.cardId } : {}),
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
