// Which chats moved between sections (archived, hidden, snoozed, deleted, in or out of a job): every row the
// server makes is compared with the one it replaces, so no writer can forget to say so.

import type { ChatSummary } from './chat-summary.js';
import { isSnoozedAt } from './roster.js';

/** The place a chat is kept out of the main list: absent for a plain active chat. */
function place(row: ChatSummary | undefined, now: number): string | null {
  if (row === undefined) return null;
  const parts = [
    row.status !== 'active' ? row.status : null,
    row.hidden ? 'hidden' : null,
    isSnoozedAt(row, now) ? 'snoozed' : null,
    row.jobId !== null ? 'job' : null,
  ].filter((p) => p !== null);
  return parts.length > 0 ? parts.join('+') : null;
}

export class SectionMoves {
  private readonly listeners = new Set<(moved: readonly ChatSummary[]) => void>();
  private moved = new Map<string, ChatSummary>();

  constructor(private readonly now: () => number) {}

  /** Hears, once per tick, the rows that changed section in it. */
  listen(listener: (moved: readonly ChatSummary[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  note(was: ChatSummary | undefined, next: ChatSummary): void {
    if (this.listeners.size === 0) return;
    const now = this.now();
    if (place(was, now) === place(next, now)) return;
    if (this.moved.size === 0) queueMicrotask(() => this.flush());
    this.moved.set(next.chatId, next);
  }

  private flush(): void {
    const moved = [...this.moved.values()];
    this.moved = new Map();
    for (const listener of this.listeners) listener(moved);
  }
}
