// The chats of one host, which change together: its snapshot of what it is doing, and its going away and
// coming back. Each reads a host's chats from the roster by index, a page at a time, so what it costs follows
// the chats that are doing something or were used lately, and never the chats there are.

import type { ChatStateEvent, HostChatFacts } from '@patch/wire';
import {
  AT_REST,
  factsOnHostSnapshot,
  isMidTurn,
  type AwayHost,
  type ChatStatusFacts,
} from './chat-status.js';
import type { ChatSummary } from '@patch/wire';
import { isAtRest } from './chat-facts.js';
import type { Roster } from './roster.js';

/** A chat used within this long before its host went away reads the outage; an older one is left as it is. */
export const OUTAGE_RELEVANCE_MS = 24 * 60 * 60 * 1000;

export interface HostScope {
  roster: Roster;
  now: () => number;
  open: (chatId: string) => Promise<ChatSummary | undefined>;
  refresh: (
    chatId: string,
    facts: ChatStatusFacts,
    opts: { tell: boolean; own: boolean; away?: AwayHost | null },
  ) => Promise<ChatStateEvent | null>;
  held: (chatId: string) => ChatSummary | undefined;
  factsOf: (chatId: string) => ChatStatusFacts;
  entries: () => Iterable<[string, { hostId: string; facts: ChatStatusFacts }]>;
  owed: (chatId: string) => boolean;
  awayOf: (hostId: string) => AwayHost | null;
  onHostFacts: (chatId: string, hostId: string) => void;
  /** The host itself spoke of the chat, `busy` when its facts show something going on. */
  heard: (chatId: string, busy: boolean) => void;
  /** The host's complete facts are applied. */
  synced: (hostId: string) => void;
}

export class HostGroup {
  /** Hosts whose full chat list has been seen since the server started. */
  private readonly seen = new Set<string>();
  private snapshots: Promise<unknown> = Promise.resolve();

  constructor(private readonly s: HostScope) {}

  synced(hostId: string): void {
    this.seen.add(hostId);
  }

  hasSynced(hostId: string): boolean {
    return this.seen.has(hostId);
  }

  async idle(): Promise<void> {
    await this.snapshots;
  }

  /**
   * A host's snapshot: each chat named takes its facts whole. With `complete` the host named every chat it
   * holds work for, so any other chat of its that has something going on is at rest.
   */
  snapshot(hostId: string, chats: readonly HostChatFacts[], complete: boolean): Promise<void> {
    const run = this.snapshots.then(() => this.apply(hostId, chats, complete));
    this.snapshots = run.catch(() => undefined);
    return run;
  }

  private async apply(
    hostId: string,
    chats: readonly HostChatFacts[],
    complete: boolean,
  ): Promise<void> {
    const named = new Map(chats.map(({ chatId, ...host }) => [chatId, host]));
    for (const [chatId, host] of named)
      this.s.heard(chatId, !isAtRest({ host, heldExpired: null }));
    if (complete) {
      for (const [chatId, entry] of this.s.entries()) {
        if (entry.hostId === hostId && !named.has(chatId)) named.set(chatId, AT_REST);
      }
      for await (const rows of this.s.roster.busyOnHost(hostId)) {
        for (const row of rows) if (!named.has(row.chatId)) named.set(row.chatId, AT_REST);
      }
    }
    for (const [chatId, host] of named) {
      const row = await this.s.open(chatId);
      if (!row) continue;
      const facts = factsOnHostSnapshot(this.s.factsOf(chatId), host);
      await this.s.refresh(chatId, facts, { tell: true, own: false });
      this.s.onHostFacts(chatId, this.s.held(chatId)?.hostId ?? row.hostId);
    }
    if (complete) this.s.synced(hostId);
  }

  /**
   * Every chat of the host that is doing something or was used lately reads its status again, each told as it
   * moves. `away` is how the host stood when it changed, for a change that may be undone before it is read.
   * The walk runs in the snapshots' queue, so a host that is back never has its snapshot overtaken by it.
   */
  awayChanged(hostId: string, away?: AwayHost | null): Promise<ChatStateEvent[]> {
    const run = this.snapshots.then(() => this.walk(hostId, away));
    this.snapshots = run.catch(() => undefined);
    return run;
  }

  private async walk(hostId: string, away?: AwayHost | null): Promise<ChatStateEvent[]> {
    const events: ChatStateEvent[] = [];
    const visited = new Set<string>();
    const visit = async (rows: ChatSummary[]): Promise<void> => {
      for (const { chatId } of rows) {
        if (visited.has(chatId) || !(await this.s.open(chatId))) continue;
        visited.add(chatId);
        const event = await this.s.refresh(chatId, this.s.factsOf(chatId), {
          tell: true,
          own: true,
          ...(away !== undefined ? { away } : {}),
        });
        if (event) events.push(event);
      }
    };
    for await (const rows of this.s.roster.busyOnHost(hostId)) await visit(rows);
    for await (const rows of this.s.roster.recentOnHost(
      hostId,
      this.s.now() - OUTAGE_RELEVANCE_MS,
    )) {
      await visit(rows);
    }
    return events;
  }

  /** The chats an outage interrupted: a turn in flight or a message held. */
  async touchedByOutage(hostId: string): Promise<string[]> {
    const ids = new Set(this.midTurn(hostId));
    for (const [chatId, entry] of this.s.entries()) {
      if (entry.hostId === hostId && this.s.owed(chatId)) ids.add(chatId);
    }
    for await (const rows of this.s.roster.busyOnHost(hostId)) {
      for (const row of rows) if (this.s.owed(row.chatId)) ids.add(row.chatId);
    }
    return [...ids];
  }

  /** The host's chats with a turn in flight or a question open. */
  midTurn(hostId: string): string[] {
    return [...this.s.entries()]
      .filter(([, entry]) => entry.hostId === hostId && isMidTurn(entry.facts))
      .map(([chatId]) => chatId);
  }
}
