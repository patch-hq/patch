// Which chats moved between sections (spec/04 § Section change hints). The
// registry's chat map is a `SectionWatchedMap`: every write, from whichever
// path, is compared with the row it replaces, so the answer to "did a chat
// change section" has one owner and no writer can forget to ask it.
import type { ChatSummary } from './chat-registry.js';
import { inSection, type QueryClock } from './chat-query.js';

const COLD_SECTIONS = ['deleted', 'archived', 'hidden', 'snoozed'] as const;

/**
 * The cold-storage place a chat is in: its lifecycle section, plus whether a job
 * spawned it. `null` for a plain active chat, which no lifecycle view lists.
 */
function placeOf(c: ChatSummary | undefined, clock: QueryClock): string | null {
  if (c === undefined) return null;
  const section = COLD_SECTIONS.find((s) => inSection(c, s, clock));
  const automation = inSection(c, 'automations', clock);
  if (section === undefined && !automation) return null;
  return `${section ?? 'active'}${automation ? '+job' : ''}`;
}

export type SectionsMoved = (count: number) => void;

/** A Map of chats that counts the rows whose cold-storage place changed, and reports once per tick. */
export class SectionWatchedMap extends Map<string, ChatSummary> {
  private moved = new Set<string>();
  private listener: SectionsMoved | null = null;

  constructor(private readonly clock: QueryClock) {
    super();
  }

  /** `listener(count)` runs once per tick in which `count` chats moved. */
  onMoved(listener: SectionsMoved | null): void {
    this.listener = listener;
  }

  override set(chatId: string, row: ChatSummary): this {
    const before = this.get(chatId);
    super.set(chatId, row);
    this.note(chatId, before, row);
    return this;
  }

  override delete(chatId: string): boolean {
    const before = this.get(chatId);
    const had = super.delete(chatId);
    this.note(chatId, before, undefined);
    return had;
  }

  private note(chatId: string, before: ChatSummary | undefined, after: ChatSummary | undefined) {
    if (this.listener === null) return;
    if (placeOf(before, this.clock) === placeOf(after, this.clock)) return;
    if (this.moved.size === 0) queueMicrotask(() => this.flushMoved());
    this.moved.add(chatId);
  }

  private flushMoved(): void {
    const count = this.moved.size;
    this.moved = new Set();
    this.listener?.(count);
  }
}
