// What the server holds in memory of a chat that is live: its last events, and the requests waiting on an
// answer. Both are bounded, and everything else is read from the database. A chat's tail is complete above its
// `floor`, so a surface catching up from a seq at or above it is answered without a read.

import type { WireEvent } from '@patch/wire';

export const TAIL_EVENTS = 200;
export const TAIL_CHATS = 256;

export type TailEntry = Record<string, unknown> & { seq: number };

interface Tail {
  floor: number;
  entries: TailEntry[];
}

export class LiveTail {
  /** Least recently written first, so the oldest goes when there are too many chats. */
  private readonly tails = new Map<string, Tail>();
  private readonly open = new Map<string, Map<string, WireEvent>>();

  constructor(
    private readonly maxEvents = TAIL_EVENTS,
    private readonly maxChats = TAIL_CHATS,
  ) {}

  /** `before` is the chat's highest seq before these entries: the tail holds everything above it. */
  record(chatId: string, before: number, entries: TailEntry[]): void {
    let tail = this.tails.get(chatId);
    if (tail) this.tails.delete(chatId);
    else tail = { floor: before, entries: [] };
    this.tails.set(chatId, tail);
    for (const entry of entries) {
      const at = tail.entries.findIndex((e) => e.seq >= entry.seq);
      if (at >= 0 && tail.entries[at]!.seq === entry.seq) tail.entries[at] = entry;
      else tail.entries.splice(at < 0 ? tail.entries.length : at, 0, entry);
    }
    for (const dropped of tail.entries.splice(
      0,
      Math.max(0, tail.entries.length - this.maxEvents),
    )) {
      tail.floor = Math.max(tail.floor, dropped.seq);
    }
    for (const oldest of this.tails.keys()) {
      if (this.tails.size <= this.maxChats) break;
      this.tails.delete(oldest);
    }
  }

  /** The entries above `seq`, or null when the tail cannot say (it starts above `seq`, or there is none). */
  since(
    chatId: string,
    seq: number,
    limit: number,
  ): { entries: TailEntry[]; more: boolean } | null {
    const tail = this.tails.get(chatId);
    if (!tail || seq < tail.floor) return null;
    const above = tail.entries.filter((e) => e.seq > seq);
    return { entries: above.slice(0, limit), more: above.length > limit };
  }

  release(chatId: string): void {
    this.tails.delete(chatId);
  }

  /** Requests are live state, not history: one is open from when it is asked until it is answered. */
  asked(request: WireEvent & { chatId: string; requestId: string }): void {
    const open = this.open.get(request.chatId) ?? new Map<string, WireEvent>();
    this.open.set(request.chatId, open);
    open.set(request.requestId, request);
  }

  answered(chatId: string, requestId: string): void {
    const open = this.open.get(chatId);
    open?.delete(requestId);
    if (open?.size === 0) this.open.delete(chatId);
  }

  openRequests(chatId: string): WireEvent[] {
    return [...(this.open.get(chatId)?.values() ?? [])];
  }
}
