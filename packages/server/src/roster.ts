// The chats the server knows, as the roster shows them: one row each, read and written by key. A section, a
// filter or a sort is an indexed query that returns a page, never the whole roster. Nothing is cached here:
// the rows of chats that are open or live are held by `ChatState`, which is what changes them.

import { folderName, type ChatQuery } from '@patch/wire';
import type { Database } from './db/database.js';
import type { ChatSummary } from './chat-summary.js';
import { ROSTER, type Cursor, type ListPage } from './roster-ops.js';

export interface RosterPage {
  chats: ChatSummary[];
  /** Pass to `list` for the page after; null on the last. */
  next: string | null;
}

export interface Count {
  count: number;
  /** The section has more than `count`: shown as "10,000+". */
  capped: boolean;
}

/** The project a chat belongs to, as the sort by project orders: kept in the row so the database can order by it. */
const projectKey = (folder: string): string => folderName(folder).toLowerCase();

const encode = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');
const decode = (text: string): Cursor =>
  JSON.parse(Buffer.from(text, 'base64url').toString()) as Cursor;

/** A snoozed chat is out of sight while its snooze runs, unless it is archived or shown anyway. */
export function isSnoozedAt(chat: ChatSummary, now: number): boolean {
  return (
    chat.snoozedUntil !== null &&
    chat.snoozedUntil > now &&
    chat.status === 'active' &&
    chat.snoozeShown !== true
  );
}

const HOST_PAGE = 200;

export class Roster {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  private async read<R>(op: Parameters<Database['read']>[0], args: unknown): Promise<R> {
    return JSON.parse(await this.db.read(op as never, args as never)) as R;
  }

  /** A chat's row, or undefined when there is no such chat. */
  async get(chatId: string): Promise<ChatSummary | undefined> {
    return (await this.read<ChatSummary | null>(ROSTER.get, { chatId })) ?? undefined;
  }

  /** Writes the row at the next position of the account feed; resolves to the row as stored. */
  async upsert(row: ChatSummary): Promise<ChatSummary> {
    return (await this.db.write(ROSTER.upsert, {
      row: { ...row, projectKey: projectKey(row.folder) } as never,
    })) as unknown as ChatSummary;
  }

  /** Merges `partial` into the row; resolves to the row, or undefined when there is no such chat. */
  async patch(chatId: string, partial: Partial<ChatSummary>): Promise<ChatSummary | undefined> {
    const row = (await this.db.write(ROSTER.patch, {
      chatId,
      partial: (partial.folder === undefined
        ? partial
        : { ...partial, projectKey: projectKey(partial.folder) }) as never,
    })) as ChatSummary | null;
    return row ?? undefined;
  }

  async remove(chatId: string): Promise<void> {
    await this.db.write(ROSTER.remove, { chatId });
  }

  async isSnoozed(chatId: string): Promise<boolean> {
    const row = await this.get(chatId);
    return row !== undefined && isSnoozedAt(row, this.now());
  }

  /** The newest position of the account feed; 0 before any chat has been written. */
  feedPosition(): Promise<number> {
    return this.read(ROSTER.feedHead, {});
  }

  /** The chats that changed after a feed position, oldest change first, at most `limit`. */
  changedSince(after: number, limit: number): Promise<ChatSummary[]> {
    return this.read(ROSTER.changedSince, { after, limit });
  }

  /** The chat a spawn naming `localId` made. */
  async bySpawnLocalId(localId: string): Promise<ChatSummary | undefined> {
    return (await this.read<ChatSummary | null>(ROSTER.bySpawnLocalId, { localId })) ?? undefined;
  }

  /** The chats a job spawned that were updated last. */
  newestOfJob(jobId: string, limit: number): Promise<ChatSummary[]> {
    return this.read(ROSTER.newestOfJob, { jobId, limit });
  }

  /** The host's chats that are doing something (their status is not idle), a page at a time. */
  async *busyOnHost(hostId: string): AsyncGenerator<ChatSummary[]> {
    for (let after = ''; ; ) {
      const rows = await this.read<ChatSummary[]>(ROSTER.busyOnHost, {
        hostId,
        after,
        limit: HOST_PAGE,
      });
      if (rows.length === 0) return;
      yield rows;
      after = rows.at(-1)!.chatId;
    }
  }

  /** The host's chats updated at or after `since`, newest first, a page at a time. */
  async *recentOnHost(hostId: string, since: number): AsyncGenerator<ChatSummary[]> {
    let at = Number.MAX_SAFE_INTEGER;
    let after = '';
    for (;;) {
      const page = await this.read<{
        rows: ChatSummary[];
        next: { at: number; after: string } | null;
      }>(ROSTER.recentOnHost, { hostId, since, at, after, limit: HOST_PAGE });
      if (page.rows.length > 0) yield page.rows;
      if (page.next === null) return;
      ({ at, after } = page.next);
    }
  }

  /** One page of the chat query. A text query is the search's: `chatIds` restricts the query to the chats it found. */
  async list(
    query: Omit<ChatQuery, 'text'>,
    at: { limit: number; cursor?: string; chatIds?: string[] },
  ): Promise<RosterPage> {
    const page = await this.read<ListPage>(ROSTER.list, {
      query,
      chatIds: at.chatIds ?? null,
      limit: at.limit,
      cursor: at.cursor === undefined ? null : decode(at.cursor),
      now: this.now(),
    });
    return {
      chats: page.rows as unknown as ChatSummary[],
      next: page.next === null ? null : encode(page.next),
    };
  }

  /** How many chats the query matches, up to a cap; a section is never counted whole. */
  count(query: Omit<ChatQuery, 'text'>, chatIds?: string[]): Promise<Count> {
    return this.read<Count>(ROSTER.count, { query, chatIds: chatIds ?? null, now: this.now() });
  }

  /** The project picker's folders: one per folder with a live chat, newest first (spec/04 § Folder roster). */
  folders(): Promise<Array<{ folder: string; hostId: string; lastUpdated: number }>> {
    return this.read(ROSTER.folders, {});
  }
}
