// The chats the server knows, as the roster shows them: one row each, read and written by key. A section, a
// filter or a sort is an indexed query that returns a page, never the whole roster. Only chats that are open
// or live are held in memory, a few hundred at most; a row evicted from there is already on the disk.

import { folderName, type ChatQuery } from '@patch/wire';
import type { Database } from './db/database.js';
import type { ChatSummary } from './chat-summary.js';
import { ROSTER, type Cursor, type ListPage } from './roster-ops.js';

export const HELD_ROWS = 500;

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

export class Roster {
  private readonly held = new Map<string, ChatSummary>();

  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
    private readonly capacity = HELD_ROWS,
  ) {}

  private async read<R>(op: Parameters<Database['read']>[0], args: unknown): Promise<R> {
    return JSON.parse(await this.db.read(op as never, args as never)) as R;
  }

  private keep(row: ChatSummary): void {
    if (!this.held.has(row.chatId)) return;
    this.hold(row);
  }

  private hold(row: ChatSummary): void {
    this.held.delete(row.chatId);
    this.held.set(row.chatId, row);
    for (const oldest of this.held.keys()) {
      if (this.held.size <= this.capacity) break;
      this.held.delete(oldest);
    }
  }

  /** Whether a snooze is in force on the chat now: a snoozed chat that needs the user is shown, not snoozed. */
  isSnoozed(chat: ChatSummary): boolean {
    return (
      chat.snoozedUntil !== null &&
      chat.snoozedUntil > this.now() &&
      chat.status === 'active' &&
      chat.snoozeShown !== true
    );
  }

  /** A chat's row, from memory when it is held, otherwise from the database. */
  async get(chatId: string): Promise<ChatSummary | undefined> {
    const held = this.held.get(chatId);
    if (held) return held;
    return (await this.read<ChatSummary | null>(ROSTER.get, { chatId })) ?? undefined;
  }

  /** Marks the chat open or live, so its row is held until released or pushed out by newer ones. */
  async open(chatId: string): Promise<ChatSummary | undefined> {
    const row = await this.get(chatId);
    if (row) this.hold(row);
    return row;
  }

  release(chatId: string): void {
    this.held.delete(chatId);
  }

  async upsert(row: ChatSummary): Promise<void> {
    await this.db.write(ROSTER.upsert, {
      row: { ...row, projectKey: projectKey(row.folder) } as never,
    });
    this.keep(row);
  }

  /** Merges `partial` into the row; resolves to the row, or undefined when there is no such chat. */
  async patch(chatId: string, partial: Partial<ChatSummary>): Promise<ChatSummary | undefined> {
    const row = (await this.db.write(ROSTER.patch, {
      chatId,
      partial: (partial.folder === undefined
        ? partial
        : { ...partial, projectKey: projectKey(partial.folder) }) as never,
    })) as ChatSummary | null;
    if (!row) return undefined;
    this.keep(row);
    return row;
  }

  async remove(chatId: string): Promise<void> {
    await this.db.write(ROSTER.remove, { chatId });
    this.held.delete(chatId);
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
