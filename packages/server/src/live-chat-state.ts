// The server's side of a chat that is live: it applies what a host reports to the chat's row, derives the
// status, and writes the row through `Roster`, which holds every row at rest. A row is held here only while it
// is recent, so memory follows the chats in use and not the chats there are.

import { hostAwayPhrase, type ChatStateEvent, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatState, ReadMarkLookup } from './chat-state.js';
import { rowOnState, spawnedRow, stateEventOf, lifecycleStamps } from './chat-row.js';
import {
  factsOfRow,
  isAtRest,
  NO_LOOKUPS,
  withStatus,
  type StatusLookups,
  type TurnDetails,
} from './chat-facts.js';
import type { ChatStatusFacts } from './chat-status.js';
import type { ChatSummary } from './chat-summary.js';
import { HostGroup } from './host-group.js';
import type { Roster } from './roster.js';
import { HeldRows } from './held-rows.js';
import { SectionMoves } from './section-moves.js';

export interface ChatStateOptions {
  roster: Roster;
  logger: Pick<Logger, 'warn' | 'error'>;
  now?: () => number;
  /** The server-owned chat to job map, which tags a job-spawned chat's row. */
  jobChatLinks?: { get(chatId: string): string | null };
}

/** A host's own word that a chat never came to exist. */
const SPAWN_TIME_ERROR_CODES: ReadonlySet<string> = new Set(['folder_not_found']);

export class LiveChatState implements ChatState {
  private readonly rows: HeldRows;
  private readonly moves: SectionMoves;
  /** What each chat with something going on is doing: the facts its status is read from. */
  private readonly facts = new Map<string, { hostId: string; facts: ChatStatusFacts }>();
  private readonly rowListeners = new Set<(row: ChatSummary) => void>();
  private readonly applied = new WeakSet<object>();
  private readonly statusListeners = new Set<(event: ChatStateEvent) => void>();
  private readonly hosts: HostGroup;
  private look: StatusLookups = NO_LOOKUPS;
  private readMarks: ReadMarkLookup | null = null;
  private readonly now: () => number;

  constructor(private readonly o: ChatStateOptions) {
    this.now = o.now ?? Date.now;
    this.rows = new HeldRows(o.roster, o.logger, (id) => this.facts.has(id));
    this.moves = new SectionMoves(this.now);
    this.hosts = new HostGroup({
      roster: o.roster,
      now: this.now,
      open: (id) => this.open(id),
      refresh: (id, facts, opts) => this.refresh(id, facts, opts),
      held: (id) => this.held(id),
      factsOf: (id) => this.factsOf(id),
      entries: () => this.facts.entries(),
      owed: (id) => this.look.owed(id),
      awayOf: (hostId) => this.look.awayOf(hostId),
      onHostFacts: (chatId, hostId) => this.hostFactsListeners.forEach((l) => l(chatId, hostId)),
    });
  }

  /** Where status reads the queue, the accounts and the hosts; set once those exist. */
  connect(look: Partial<StatusLookups>, readMarks?: ReadMarkLookup): void {
    this.look = { ...this.look, ...look };
    if (readMarks) this.readMarks = readMarks;
  }

  // Rows

  open(chatId: string): Promise<ChatSummary | undefined> {
    return this.rows.open(chatId);
  }

  pin(chatId: string): Promise<ChatSummary | undefined> {
    return this.rows.pin(chatId);
  }

  unpin(chatId: string): void {
    this.rows.unpin(chatId);
  }

  release(chatId: string): void {
    this.rows.release(chatId);
  }

  held(chatId: string): ChatSummary | undefined {
    return this.rows.get(chatId)?.row;
  }

  /** Hear each row as it is made, before it is written. */
  onRow(listener: (row: ChatSummary) => void): () => void {
    this.rowListeners.add(listener);
    return () => this.rowListeners.delete(listener);
  }

  onSectionsMoved(listener: (moved: readonly ChatSummary[]) => void): () => void {
    return this.moves.listen(listener);
  }

  /** Makes `next` the chat's row now, and writes it. Resolves to the row as stored, with its place in the feed. */
  private put(next: ChatSummary, turn?: TurnDetails): Promise<ChatSummary> {
    const was = this.rows.get(next.chatId);
    this.moves.note(was?.row, next);
    this.rows.hold(next.chatId, { row: next, turn: turn ?? was?.turn });
    for (const listener of this.rowListeners) listener(next);
    return this.rows.write(next);
  }

  async settled(): Promise<void> {
    await this.rows.settled();
    await this.hosts.idle();
  }

  // What hosts report

  observe(event: WireEvent): Promise<void> {
    if (this.applied.has(event)) return Promise.resolve();
    this.applied.add(event);
    switch (event.type) {
      case 'folders.list':
        this.hosts.synced(event.hostId);
        return Promise.resolve();
      case 'host.chat_facts':
        return this.hosts.snapshot(event.hostId, event.chats, event.complete === true);
      case 'chat.spawned':
        return this.spawned(event);
      case 'chat.branches':
        return this.changeHeld(event, (row) => ({
          ...row,
          branches: event.branches,
          activeBranchId: event.activeBranchId,
        }));
      case 'chat.state':
        return this.stateOf(event);
      case 'chat.error':
        return SPAWN_TIME_ERROR_CODES.has(event.error.code)
          ? this.remove(event.chatId)
          : Promise.resolve();
      default:
        return Promise.resolve();
    }
  }

  /** A frame another stage passed on in a changed form: already applied, so `observe` leaves it. */
  markApplied(event: WireEvent): void {
    this.applied.add(event);
  }

  gate(event: WireEvent): WireEvent {
    void this.observe(event);
    let out = event;
    const row = event.type === 'chat.state' ? this.held(event.chatId) : undefined;
    if (event.type === 'chat.state' && row) {
      // Whatever a host put in these is not the server's word, so it goes.
      const { chatStatus: _status, feedPos: _pos, ...facts } = event;
      void _status;
      void _pos;
      out = {
        ...facts,
        ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
        ...(row.feedPos !== undefined ? { feedPos: row.feedPos } : {}),
      };
    }
    this.applied.add(out);
    return out;
  }

  private async spawned(event: Extract<WireEvent, { type: 'chat.spawned' }>): Promise<void> {
    if (this.held(event.chatId)) return;
    const row = spawnedRow(event, this.o.jobChatLinks?.get(event.chatId) ?? null, this.now());
    await this.put(row);
  }

  private async changeHeld(
    event: { chatId: string; type: string },
    change: (row: ChatSummary) => ChatSummary,
  ): Promise<void> {
    const row = this.held(event.chatId);
    if (!row) return;
    await this.put(change(row));
  }

  private async stateOf(event: Extract<WireEvent, { type: 'chat.state' }>): Promise<void> {
    const was = this.held(event.chatId);
    if (!was) {
      this.o.logger.warn(
        { chatId: event.chatId, type: 'chat.state' },
        'chat-state: ignoring chat.state for a chat with no row',
      );
      return;
    }
    const row = rowOnState(was, event, this.now());
    const next = withStatus(row, this.factsOf(event.chatId), this.look, this.now(), {
      own: false,
      logger: this.o.logger,
    });
    const turn: TurnDetails = {
      ...(event.turnOrigin !== undefined ? { turnOrigin: event.turnOrigin } : {}),
      ...(event.stoppedBy !== undefined ? { stoppedBy: event.stoppedBy } : {}),
      ...(event.turnSummary !== undefined ? { turnSummary: event.turnSummary } : {}),
    };
    await this.put(next, turn);
  }

  private async remove(chatId: string): Promise<void> {
    this.readMarks?.forget(chatId);
    this.facts.delete(chatId);
    this.rows.release(chatId);
    await this.rows.enqueue(chatId, () => this.o.roster.remove(chatId));
  }

  // Status

  factsOf(chatId: string): ChatStatusFacts {
    return this.facts.get(chatId)?.facts ?? factsOfRow(this.held(chatId));
  }

  /**
   * Takes `facts` for the chat, reads its status from them and writes the row if the status moved. Resolves
   * to the chat's `chat.state` when anything a surface draws moved; with `tell`, status listeners hear it too.
   */
  private async refresh(
    chatId: string,
    facts: ChatStatusFacts,
    opts: { tell: boolean; own: boolean },
  ): Promise<ChatStateEvent | null> {
    const held = this.rows.get(chatId);
    if (!held) return null;
    if (isAtRest(facts)) this.facts.delete(chatId);
    else this.facts.set(chatId, { hostId: held.row.hostId, facts });
    const next = withStatus(held.row, facts, this.look, this.now(), {
      own: opts.own,
      logger: this.o.logger,
    });
    if (next === held.row) return null;
    const event = this.eventOf(await this.put(next), this.rows.get(chatId)?.turn);
    if (opts.tell) this.statusListeners.forEach((l) => l(event));
    return event;
  }

  recompute(chatId: string): void {
    void this.open(chatId).then((row) =>
      row ? this.refresh(chatId, this.factsOf(chatId), { tell: true, own: true }) : null,
    );
  }

  accountStatesChanged(): void {
    for (const [chatId, { facts }] of this.facts) {
      if (facts.host.owed === null && facts.host.failed === null) continue;
      void this.open(chatId).then(() => this.refresh(chatId, facts, { tell: true, own: true }));
    }
  }

  async markHeldExpired(chatId: string, message: string): Promise<ChatStateEvent | null> {
    if (!(await this.open(chatId))) return null;
    const facts = { ...this.factsOf(chatId), heldExpired: message };
    return this.refresh(chatId, facts, { tell: false, own: true });
  }

  onStatus(listener: (event: ChatStateEvent) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  // Host group

  hostAwayChanged(hostId: string): Promise<ChatStateEvent[]> {
    return this.hosts.awayChanged(hostId);
  }

  chatsTouchedByOutage(hostId: string, activeSince: number): Promise<string[]> {
    return this.hosts.touchedByOutage(hostId, activeSince);
  }

  midTurnChatIds(hostId: string): string[] {
    return this.hosts.midTurn(hostId);
  }

  hasSynced(hostId: string): boolean {
    return this.hosts.hasSynced(hostId);
  }

  isHostAway(hostId: string): boolean {
    return this.look.awayOf(hostId) !== null;
  }

  hostGonePhrase(hostId: string, hostName: string): string {
    return hostAwayPhrase(hostName, this.look.awayOf(hostId)?.kind ?? 'offline');
  }

  private readonly hostFactsListeners = new Set<(chatId: string, hostId: string) => void>();
  onHostFacts(listener: (chatId: string, hostId: string) => void): void {
    this.hostFactsListeners.add(listener);
  }

  // What the server itself changes

  async rehome(chatId: string, hostId: string, folder: string): Promise<ChatStateEvent | null> {
    const row = await this.open(chatId);
    if (!row) return null;
    const entry = this.facts.get(chatId);
    if (entry) entry.hostId = hostId;
    return this.eventOf(await this.put({ ...row, hostId, folder }));
  }

  async setDeleted(chatId: string, deleted: boolean): Promise<void> {
    const row = await this.open(chatId);
    if (!row) return;
    const status = deleted ? 'deleted' : 'active';
    const { archivedAt: _a, deletedAt: _d, ...rest } = row;
    void _a;
    void _d;
    await this.put({ ...rest, status, ...lifecycleStamps(row, status, this.now()) });
  }

  async setMessageCount(chatId: string, count: number): Promise<void> {
    const row = await this.open(chatId);
    if (row && row.messageCount !== count) await this.put({ ...row, messageCount: count });
  }

  async linkContinuation(newChatId: string, oldChatId: string): Promise<ChatStateEvent[]> {
    const [fresh, old] = await Promise.all([this.open(newChatId), this.open(oldChatId)]);
    if (!fresh) throw new Error(`linkContinuation: unknown chat ${newChatId}`);
    if (!old) throw new Error(`linkContinuation: unknown chat ${oldChatId}`);
    const stored = await Promise.all([
      this.put({ ...fresh, continuedFrom: oldChatId }),
      this.put({ ...old, continuedIn: newChatId }),
    ]);
    return stored.map((row) => this.eventOf(row));
  }

  async recordSpawnLocalId(chatId: string, localId: string): Promise<void> {
    const row = await this.open(chatId);
    if (!row) throw new Error(`recordSpawnLocalId: unknown chat ${chatId}`);
    await this.put({ ...row, spawnLocalId: localId });
  }

  // What surfaces are sent

  withReadSeq(row: ChatSummary): ChatSummary & { readSeq?: number } {
    return this.readMarks ? { ...row, readSeq: this.readMarks.get(row.chatId) } : row;
  }

  /** A chat's read mark moved: its row changed, so the account feed carries it. */
  readMarkChanged(chatIds: readonly string[]): void {
    for (const chatId of chatIds) {
      void this.open(chatId).then(
        (row) => row && this.rows.enqueue(chatId, () => this.o.roster.patch(chatId, {})),
      );
    }
  }

  stateEventFor(chatId: string): ChatStateEvent | null {
    const held = this.rows.get(chatId);
    return held ? this.eventOf(held.row, held.turn) : null;
  }

  private eventOf(
    row: ChatSummary,
    turn: TurnDetails | undefined = this.rows.get(row.chatId)?.turn,
  ) {
    return stateEventOf(row, turn, this.readMarks?.get(row.chatId));
  }
}
