// What the server knows about a chat that is live: the facts a host reports and the ones only the server holds,
// from which a chat's status and its roster row are derived. The roster (`roster.ts`) owns every row at rest and
// every query over them; this owns what changes a row. A row is held here only while its chat is open or live.
//
// Who learns what: a host frame reaches `observe`, which derives the row and hands it to `Roster.upsert`; the
// status feed (`onStatus`) tells surfaces what the row's change means. Nobody reads rows from here to list,
// count or find chats: that is `Roster`, which holds the same rows durably.

import type { ChatStateEvent, WireEvent } from '@patch/wire';
import type { StatusLookups } from './chat-facts.js';
import type { AwayHost, ChatStatusFacts } from './chat-status.js';
import type { ChatSummary } from '@patch/wire';

export interface ReadMarkLookup {
  get(chatId: string): number;
  forget(chatId: string): void;
}

export interface ChatState {
  /**
   * Holds the chat's row so the sync calls below can answer for it. Await it for the chat of a frame before
   * `observe`; a chat with no row resolves undefined. Rows are held while recent and dropped as newer ones
   * come, so a held row is never a promise that it stays.
   */
  open(chatId: string): Promise<ChatSummary | undefined>;
  release(chatId: string): void;
  /** A row held right now. Sync, for the few paths that cannot wait: a socket frame, a link lookup. */
  held(chatId: string): ChatSummary | undefined;
  /** The held row as last written, which is as far as surfaces have been told. */
  stored(chatId: string): ChatSummary | undefined;
  /** The row with this server's read mark applied; for what a surface is sent. */
  withReadSeq(row: ChatSummary): ChatSummary & { readSeq?: number };

  /**
   * Applies one host event to the held row. Sync on held state, so the next event sees it; resolves once the
   * roster holds the result, and the row then carries its place in the account feed. Applying an event twice
   * does nothing the second time. Resolves to the row the frame made: later frames may have changed it since.
   */
  observe(event: WireEvent): Promise<ChatSummary | undefined>;
  /** `observe`, then the frame as surfaces are sent it: the status the server decided, never a host's. */
  gate(event: WireEvent): WireEvent;
  /** Resolves once the facts the host has sent so far are applied, so a status read next is read from them. */
  factsApplied(hostId: string): Promise<void>;
  /** The server is stopping: no write starts from here (see `settled`). */
  stop(): void;
  /** Resolves once every write made so far is in the database. Shutdown and tests wait on it. */
  settled(): Promise<void>;

  /** Server-owned changes of a row. Each resolves once the roster holds it. */
  rehome(chatId: string, hostId: string, folder: string): Promise<ChatStateEvent | null>;
  /** Applies a person's archive, delete, pin, snooze or hide to the row; resolves to the `chat.state` to broadcast, null if nothing moved. */
  changeByPerson(chatId: string, event: WireEvent): Promise<ChatStateEvent | null>;
  setMessageCount(chatId: string, count: number): Promise<void>;
  linkContinuation(newChatId: string, oldChatId: string): Promise<ChatStateEvent[]>;
  holdSpawn(spawn: {
    chatId: string;
    hostId: string;
    folder: string;
    localId: string | undefined;
    hidden: boolean;
  }): Promise<ChatStateEvent>;
  recordSpawnLocalId(chatId: string, localId: string): Promise<void>;
  markHeldExpired(chatId: string, message: string): Promise<ChatStateEvent | null>;
  /** A host refused a spawn held for it: the chat reads Not sent with `message`, once. Null when no spawn was held. */
  refuseHeldSpawn(chatId: string, message: string): Promise<ChatStateEvent | null>;

  /** Re-derives status after something it reads changed. */
  recompute(chatId: string): Promise<void>;
  accountStatesChanged(): void;
  readMarkChanged(chatIds: readonly string[]): void;
  /** Every chat of the host reads its status again, each told as it moves; `away` is how the host stood when it changed, for a change that may be undone before it is read. Resolves to those that changed. */
  hostAwayChanged(hostId: string, away?: AwayHost | null): Promise<ChatStateEvent[]>;
  /** The chats a host's outage interrupted: a turn in flight or a message held. */
  chatsTouchedByOutage(hostId: string): Promise<string[]>;
  midTurnChatIds(hostId: string): string[];
  /** How a host that is away is away; a host that is not away reads offline, as it is when its link is down. */
  hostAwayKind(hostId: string): 'restarting' | 'offline';
  isHostAway(hostId: string): boolean;
  /** The host's full chat list has been seen, so an unknown chat is not on it. */
  hasSynced(hostId: string): boolean;
  /**
   * A spawn has been sent for this chat. The chat's row is made for `jobId` when it lands, and with `owesFirstTurn`
   * it reads running until the host's facts show that turn, never idle. Cleared when the host refuses it.
   */
  expectSpawn(chatId: string, spawn: { jobId: string | null; owesFirstTurn: boolean }): void;
  /** The chat's host refused something with `chat_not_found`: it does not hold the chat, until it next speaks of it. `message` is what the chat's status says meanwhile. */
  hostLacks(chatId: string, hostId: string, message: string): Promise<void>;
  lostOnHost(chatId: string): boolean;
  /** A host's complete chat facts have been applied: every status it changes is told before this. */
  onHostSynced(listener: (hostId: string) => void): () => void;
  /** Where status reads the queue, the accounts and the hosts; set once those exist. */
  connect(look: Partial<StatusLookups>, readMarks?: ReadMarkLookup): void;
  /** What the status of a chat is read from. */
  factsOf(chatId: string): ChatStatusFacts;

  stateEventFor(chatId: string): ChatStateEvent | null;
  /** Hear every status change a fact made on its own: no host frame carries those, so surfaces are sent this one. */
  onStatus(listener: (event: ChatStateEvent) => void): () => void;
  /** Hear each tick's chats that changed section (archived, hidden, snoozed, deleted, in or out of a job). */
  onSectionsMoved(listener: (moved: readonly ChatSummary[]) => void): () => void;
  onHostFacts(listener: (chatId: string, hostId: string) => void): void;
}
