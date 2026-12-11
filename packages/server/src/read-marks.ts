// The account's read mark per chat (spec/05 § Chat status): `readSeq`, the
// highest agent-message seq the user has read. One mark for every surface, kept
// in `<dataDir>/read-marks.json` (atomic write). Losing it only re-marks chats,
// so an unreadable file is logged loudly and the marks start again from the
// seed, never thrown.
//
// A mark is only ever set from the registry's own newest agent message, never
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

export interface ReadMarkSource {
  chatIds(): Iterable<string>;
  /** The seq of the chat's newest agent message, or undefined while it has none. */
  lastMessageSeq(chatId: string): number | undefined;
}

export class ReadMarkStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn'>;
  private readonly source: ReadMarkSource;
  private marks = new Map<string, number>();
  private readonly handlers = new Set<(change: ReadMarkChange) => void>();

  constructor(opts: { dataDir?: string; logger: Pick<Logger, 'warn'>; source: ReadMarkSource }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'read-marks.json') : null;
    this.logger = opts.logger;
    this.source = opts.source;
    if (!this.load()) {
      // First run: every chat there is counts as read, so nothing opens as a wall of unread.
      for (const id of opts.source.chatIds()) {
        const last = opts.source.lastMessageSeq(id);
        if (last !== undefined) this.marks.set(id, last);
      }
      this.save();
    }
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
      this.logger.warn(
        { path: this.path, err: (err as Error).message },
        'read-marks: unreadable file; marking every chat read again',
      );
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
  markRead(chatIds: readonly string[], surfaceId?: string): string[] {
    return this.set(chatIds, surfaceId, (last, cur) => Math.max(cur, last));
  }

  /** Make the chat's newest agent message unread, leaving a chat that already is. */
  markUnread(chatIds: readonly string[], surfaceId?: string): string[] {
    return this.set(chatIds, surfaceId, (last, cur) => Math.min(cur, last - 1));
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
    chatIds: readonly string[],
    surfaceId: string | undefined,
    next: (last: number, current: number) => number,
  ): string[] {
    const moved: string[] = [];
    for (const id of chatIds) {
      const last = this.source.lastMessageSeq(id);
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
