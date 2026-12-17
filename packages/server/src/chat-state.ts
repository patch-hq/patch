// What the server knows about a chat that is live: the facts a host reports and the ones only the server holds,
// from which a chat's status and its roster row are derived. The roster (`roster.ts`) owns every row at rest and
// every query over them; this owns what changes a row. A row is held here only while its chat is open or live.
//
// Who learns what: a host frame reaches `observe`, which derives the row and hands it to `Roster.upsert`; the
// status feed (`onStatus`) tells surfaces what the row's change means. Nobody reads rows from here to list,
// count or find chats: that is `Roster`, which holds the same rows durably.

import type { ChatStateEvent, WireEvent } from '@patch/wire';
import type { ChatSummary } from './chat-summary.js';

export interface ReadMarkLookup {
  get(chatId: string): number;
  forget(chatId: string): void;
}

export interface ChatState {
  /**
   * Holds the chat's row so the sync calls below can answer for it. Await it for the chat of a frame before
   * `observe`; a chat with no row resolves undefined. Released when the chat is no longer live or open.
   */
  open(chatId: string): Promise<ChatSummary | undefined>;
  release(chatId: string): void;
  /** A row held right now. Sync, for the few paths that cannot wait: a socket frame, a link lookup. */
  held(chatId: string): ChatSummary | undefined;
  /** The row with this server's read mark applied; for what a surface is sent. */
  withReadSeq(row: ChatSummary): ChatSummary & { readSeq?: number };

  /** Applies one host event to the held row and writes the result through `Roster`. Sync on held state. */
  observe(event: WireEvent): void;
  /** Resolves once every row `observe` has written is in the database. Shutdown and tests wait on it. */
  settled(): Promise<void>;

  /** Server-owned changes of a row. Each resolves once the roster holds it. */
  rehome(chatId: string, hostId: string, folder: string): Promise<ChatStateEvent | null>;
  setDeleted(chatId: string, deleted: boolean): Promise<void>;
  linkContinuation(newChatId: string, oldChatId: string): Promise<ChatStateEvent[]>;
  recordSpawnLocalId(chatId: string, localId: string): Promise<void>;
  markHeldExpired(chatId: string, message: string): Promise<ChatStateEvent | null>;

  /** Re-derives status after something it reads changed. */
  recompute(chatId: string): void;
  accountStatesChanged(): void;
  readMarkChanged(chatIds: readonly string[]): void;
  /** The chats a host's outage touched, and the ones a restart caught mid-turn, for the away notice. */
  hostAwayChanged(hostId: string): ChatStateEvent[];
  chatsTouchedByOutage(hostId: string, activeSince: number): Promise<string[]>;
  midTurnChatIds(hostId: string): Promise<string[]>;
  hostGonePhrase(hostId: string, hostName: string): string;
  /** The host's full chat list has been seen, so an unknown chat is not on it. */
  hasSynced(hostId: string): boolean;

  stateEventFor(chatId: string): ChatStateEvent | null;
  onStatus(listener: (event: ChatStateEvent) => void): () => void;
  onHostFacts(listener: (chatId: string, hostId: string) => void): void;
}
