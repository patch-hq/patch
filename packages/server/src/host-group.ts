// The chats of one host, which change together: its snapshot of what it is doing, and its going away and
// coming back. Each reads a host's chats from the roster by index, a page at a time, so what it costs follows
// the chats that are doing something or were used lately, and never the chats there are.

import type { ChatStateEvent, HostChatFacts } from '@patch/wire';
import {
  AT_REST,
  emptyFacts,
  factsOnHostSnapshot,
  isInterruptible,
  isMidTurn,
  type AwayHost,
  type ChatStatusFacts,
} from './chat-status.js';
import type { ChatSummary } from '@patch/wire';
import { isAtRest } from './chat-facts.js';
import type { Roster } from './roster.js';

/** A chat used within this long before its host went away reads the outage; an older one is left as it is. */
export const OUTAGE_RELEVANCE_MS = 24 * 60 * 60 * 1000;

/** A chat's row on its way to the disk: its `chat.state` once there, null when nothing moved. */
type Written = Promise<ChatStateEvent | null>;

export interface HostScope {
  /** The roster, once it holds every row as it is now: a query of it must not miss one still being written. */
  roster: () => Promise<Roster>;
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
  /** Each host's snapshots and walks, applied one after another, whatever other hosts are doing. */
  private readonly queues = new Map<string, { applied: Promise<void>; told: Promise<void> }>();

  constructor(private readonly s: HostScope) {}

  synced(hostId: string): void {
    this.seen.add(hostId);
  }

  hasSynced(hostId: string): boolean {
    return this.seen.has(hostId);
  }

  /** Resolves once everything hosts have said so far is applied, written and told. */
  async idle(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.told));
  }

  /** Resolves once everything the host has said of its chats so far is applied. */
  async applied(hostId: string): Promise<void> {
    await this.queues.get(hostId)?.applied;
  }

  /** Runs `work` in the host's turn, and `after` once every change it made is written and told. Resolves to those that moved a chat. */
  private enqueue(
    hostId: string,
    work: (changed: (written: Written) => void) => Promise<void>,
    after: () => void = () => undefined,
  ): Promise<ChatStateEvent[]> {
    const before = this.queues.get(hostId);
    const writes: Written[] = [];
    const applied = this.applied(hostId).then(() =>
      work((written) => {
        // It is awaited below, after the rest of the work: until then a failure is nobody's yet.
        written.catch(() => undefined);
        writes.push(written);
      }),
    );
    const told = applied.then(async () => {
      const events = await Promise.all(writes);
      after();
      return events.filter((event) => event !== null);
    });
    this.queues.set(hostId, {
      applied: applied.catch(() => undefined),
      told: told.then(
        () => before?.told,
        () => before?.told,
      ),
    });
    return told;
  }

  /**
   * A host's snapshot: each chat named takes its facts whole. With `complete` the host named every chat it
   * holds work for, so any other chat of its that has something going on is at rest.
   */
  async snapshot(
    hostId: string,
    chats: readonly HostChatFacts[],
    complete: boolean,
  ): Promise<void> {
    await this.enqueue(
      hostId,
      (changed) => this.apply(hostId, chats, complete, changed),
      () => complete && this.s.synced(hostId),
    );
  }

  private async apply(
    hostId: string,
    chats: readonly HostChatFacts[],
    complete: boolean,
    changed: (written: Written) => void,
  ): Promise<void> {
    const spoken = new Set(chats.map(({ chatId }) => chatId));
    const named = new Map(chats.map(({ chatId, ...host }) => [chatId, host]));
    for (const [chatId, host] of named) this.s.heard(chatId, !isAtRest({ ...emptyFacts(), host }));
    if (complete) {
      for (const [chatId, entry] of this.s.entries()) {
        if (entry.hostId === hostId && !named.has(chatId)) named.set(chatId, AT_REST);
      }
      for await (const rows of (await this.s.roster()).busyOnHost(hostId)) {
        for (const row of rows) if (!named.has(row.chatId)) named.set(row.chatId, AT_REST);
      }
    }
    for (const [chatId, host] of named) {
      const row = await this.s.open(chatId);
      if (!row) continue;
      const facts = factsOnHostSnapshot(this.s.factsOf(chatId), host, spoken.has(chatId));
      changed(this.s.refresh(chatId, facts, { tell: true, own: false }));
      this.s.onHostFacts(chatId, this.s.held(chatId)?.hostId ?? row.hostId);
    }
  }

  /**
   * Every chat of the host that is doing something or was used lately reads its status again, each told as it
   * moves. `away` is how the host stood when it changed, for a change that may be undone before it is read.
   * The walk runs in the host's queue, so a host that is back never has its snapshot overtaken by it.
   */
  awayChanged(hostId: string, away?: AwayHost | null): Promise<ChatStateEvent[]> {
    return this.enqueue(hostId, (changed) => this.walk(hostId, away, changed));
  }

  private async walk(
    hostId: string,
    away: AwayHost | null | undefined,
    changed: (written: Written) => void,
  ): Promise<void> {
    const visited = new Set<string>();
    const visit = async (rows: ChatSummary[]): Promise<void> => {
      for (const { chatId } of rows) {
        if (visited.has(chatId) || !(await this.s.open(chatId))) continue;
        visited.add(chatId);
        changed(
          this.s.refresh(chatId, this.s.factsOf(chatId), {
            tell: true,
            own: true,
            ...(away !== undefined ? { away } : {}),
          }),
        );
      }
    };
    for await (const rows of (await this.s.roster()).busyOnHost(hostId)) await visit(rows);
    for await (const rows of (await this.s.roster()).recentOnHost(
      hostId,
      this.s.now() - OUTAGE_RELEVANCE_MS,
    )) {
      await visit(rows);
    }
  }

  /** The chats an outage interrupted: a turn in flight or about to start, or a message held. */
  async touchedByOutage(hostId: string): Promise<string[]> {
    const ids = new Set<string>();
    for (const [chatId, entry] of this.s.entries()) {
      if (entry.hostId !== hostId) continue;
      if (isInterruptible(entry.facts) || this.s.owed(chatId)) ids.add(chatId);
    }
    for await (const rows of (await this.s.roster()).busyOnHost(hostId)) {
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
