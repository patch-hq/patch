// A chat that needs the user (spec/09 § Waiting on you). The server's own status, `waiting_for_user`, is the one
// fact: an approval, a question, a hand-off and an open card all arrive as it. This pushes when a chat comes to
// need the user or gains a new ask, once for each ask. A snoozed chat is never pushed to; when its snooze ends its
// next frame finds the asks fresh.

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
import type { NotificationRouter } from './router.js';
import { ToldAsks } from './told-asks.js';

export interface NeedsYouDeps {
  db: Database;
  chats: Pick<ChatState, 'held'>;
  router: Pick<NotificationRouter, 'route'>;
  /** The requests a chat's turn is parked on. */
  openRequests: (chatId: string, row: ChatSummary) => Promise<WireEvent[]>;
  /** Puts the push on the bell. */
  bell: (event: NotifyEvent) => void;
  isSilent: (row: ChatSummary) => boolean;
  logger: Pick<Logger, 'warn' | 'error'>;
}

const MAX_NAME_CHARS = 40;

/** The chat's name as it stands before an ask: short, so the ask is what shows. An agent may have chosen it. */
function shownName(row: ChatSummary): string {
  const name = [...stripMarkdown(markHidden(row.name ?? row.preview ?? 'unnamed chat'))];
  if (name.length <= MAX_NAME_CHARS) return name.join('');
  return `${name.slice(0, MAX_NAME_CHARS).join('').trimEnd()}…`;
}

const noticeOf = (row: ChatSummary, line: string): string => `${shownName(row)} needs you: ${line}`;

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
  return said === stripMarkdown(noticeOf(row, ask.line));
}

export class NeedsYouNotifier {
  private readonly told: ToldAsks;
  /** One thing at a time, so a chat's frames are dealt with in the order they came. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: NeedsYouDeps) {
    this.told = new ToldAsks(deps);
  }

  /** Reads the saved rows ahead of the first frame, so a chat already told is not told again. */
  start(): void {
    void this.queued(() => this.told.load());
  }

  /** What each chat that needs the user is asking first, in the words an answer given outside the chat goes with. */
  async waitingAsks(): Promise<WaitingAsk[]> {
    const asks = await Promise.all(
      this.told.chatIds().map(async (chatId): Promise<WaitingAsk[]> => {
        const row = this.deps.chats.held(chatId);
        if (!this.waiting(row)) return [];
        const [ask] = openAsks(row, await this.deps.openRequests(chatId, row));
        if (ask === undefined) return [];
        const notice = noticeOf(row, ask.line);
        return [{ chatId, line: ask.line, notice, ...answersFor(ask, notice) }];
      }),
    );
    return asks.flat();
  }

  /** The chat frames the server has applied: each says whether its chat needs the user now. */
  observe(event: WireEvent): void {
    if (event.type === 'chat.state') void this.queued(() => this.settle(event.chatId));
  }

  private queued(task: () => Promise<void>): Promise<void> {
    this.tail = this.tail.then(task).catch((err: unknown) => {
      this.deps.logger.error({ err: (err as Error).message }, 'needs-you: failed');
    });
    return this.tail;
  }

  /** A chat whose asks reach the user: one that is archived, special or snoozed has none told. */
  private reachable(row: ChatSummary | undefined): row is ChatSummary {
    return (
      row !== undefined &&
      row.status === 'active' &&
      !isReservedSpecialThread(row.chatId) &&
      !this.deps.isSilent(row)
    );
  }

  private waiting(row: ChatSummary | undefined): row is ChatSummary {
    return this.reachable(row) && row.chatStatus?.state === 'waiting_for_user';
  }

  private async settle(chatId: string): Promise<void> {
    const row = this.deps.chats.held(chatId);
    if (row?.chatStatus?.away !== undefined) return;
    if (!this.reachable(row)) return this.told.drop(chatId);
    const told = this.told.get(chatId);
    if (!this.waiting(row) && told === undefined) return;
    const requests = await this.deps.openRequests(chatId, row);
    // The chat can be answered while its requests are read: judge it as it is now, not as it was.
    const now = this.deps.chats.held(chatId);
    if (!this.reachable(now)) return this.told.drop(chatId);
    const asks = openAsks(now, requests);
    const keys = asks.map((a) => a.key);
    if (this.waiting(now)) {
      if (asks.length === 0) {
        this.deps.logger.error({ chatId }, 'needs-you: waiting for the user with nothing asked');
      }
      const fresh = asks.find((a) => !told?.includes(a.key));
      if (fresh) {
        this.push(now, asks, fresh);
        return this.told.put(chatId, keys);
      }
    }
    // An ask stays told for as long as it is open, through any turns the chat runs meanwhile.
    const open = told?.filter((key) => keys.includes(key)) ?? [];
    if (open.length === 0) this.told.drop(chatId);
    else if (open.length !== told?.length) this.told.put(chatId, open);
  }

  private push(row: ChatSummary, asks: Ask[], lead: Ask): void {
    const more = asks.length > 1 ? `, and ${asks.length - 1} more` : '';
    const message = `${noticeOf(row, lead.line)}${more}`;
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
    this.deps.bell(event);
    this.deps.router.route(event).catch((err: unknown) => {
      this.deps.logger.warn(
        { chatId: row.chatId, err: (err as Error).message },
        'needs-you: push failed',
      );
    });
  }
}
