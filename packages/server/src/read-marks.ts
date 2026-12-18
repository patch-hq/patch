// The account's read mark per chat (spec/05 § Chat status): `readSeq`, the
// highest agent-message seq the user has read. One mark for every surface, kept
// in `<dataDir>/read-marks.json` (atomic write). A file that cannot be read is
// logged as an error and told to the account, since every chat then reads as
// unread; the marks start empty, never thrown.
//
// A mark is only ever set from the chat's own newest agent message, never
// from what a surface has loaded, so opening a chat before its last message
// arrives still reads it.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';

/** The mark of a chat nothing has been read in. */
export const NOTHING_READ = -1;

export interface ReadMarkChange {
  chatIds: string[];
  /** The surface that asked; absent when the server itself changed the mark. */
  surfaceId?: string;
}

/** A chat and the seq of its newest agent message, undefined while it has none: what a mark is set against. */
export interface ChatSeq {
  chatId: string;
  lastMessageSeq?: number | undefined;
}

export class ReadMarkStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn' | 'error'>;
  private readonly onUnreadable: (message: string) => void;
  private marks = new Map<string, number>();
  private readonly handlers = new Set<(change: ReadMarkChange) => void>();

  constructor(opts: {
    dataDir?: string;
    logger: Pick<Logger, 'warn' | 'error'>;
    /** Told in words a person reads when the marks file could not be read. */
    onUnreadable: (message: string) => void;
  }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'read-marks.json') : null;
    this.logger = opts.logger;
    this.onUnreadable = opts.onUnreadable;
    this.load();
  }

  /** Whether a file was read; false for none, or one that could not be. */
  private load(): boolean {
    if (!this.path || !existsSync(this.path)) return false;
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>;
      const entries = Object.entries(raw);
      if (entries.some(([, v]) => !Number.isInteger(v))) throw new Error('malformed');
      this.marks = new Map(entries as [string, number][]);
      return true;
    } catch (err) {
      const reason = (err as Error).message;
      this.logger.error({ path: this.path, err: reason }, 'read-marks: unreadable file');
      this.onUnreadable(`Read marks could not be read (${reason}), so every chat shows as unread.`);
      return false;
    }
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.marks)), 'utf8');
    renameSync(tmp, this.path);
  }

  get(chatId: string): number {
    return this.marks.get(chatId) ?? NOTHING_READ;
  }

  /** Read to the chat's newest agent message. Returns the chats whose mark moved. */
  markRead(chats: readonly ChatSeq[], surfaceId?: string): string[] {
    return this.set(chats, surfaceId, (last, cur) => Math.max(cur, last));
  }

  /** Make the chat's newest agent message unread, leaving a chat that already is. */
  markUnread(chats: readonly ChatSeq[], surfaceId?: string): string[] {
    return this.set(chats, surfaceId, (last, cur) => Math.min(cur, last - 1));
  }

  /** The chat is gone for good. */
  forget(chatId: string): void {
    if (this.marks.delete(chatId)) this.save();
  }

  onChange(handler: (change: ReadMarkChange) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private set(
    chats: readonly ChatSeq[],
    surfaceId: string | undefined,
    next: (last: number, current: number) => number,
  ): string[] {
    const moved: string[] = [];
    for (const { chatId: id, lastMessageSeq: last } of chats) {
      if (last === undefined) continue;
      const cur = this.get(id);
      const mark = next(last, cur);
      if (mark === cur) continue;
      this.marks.set(id, mark);
      moved.push(id);
    }
    if (moved.length === 0) return moved;
    this.save();
    const change: ReadMarkChange = { chatIds: moved, ...(surfaceId ? { surfaceId } : {}) };
    for (const h of this.handlers) {
      try {
        h(change);
      } catch (err) {
        this.logger.warn({ err: (err as Error).message }, 'read-marks: handler threw');
      }
    }
    return moved;
  }
}
