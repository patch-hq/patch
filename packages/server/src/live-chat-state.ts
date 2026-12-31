// The server's side of a chat that is live: it applies what a host reports to the chat's row, derives the
// status, and writes the row through `Roster`, which holds every row at rest. A row is held here only while it
// is recent, so memory follows the chats in use and not the chats there are.

import { type ChatStateEvent, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { ChatState, ReadMarkLookup } from './chat-state.js';
import { stateEventOf } from './chat-row.js';
import {
  factsOfRow,
  isAtRest,
  NO_LOOKUPS,
  withStatus,
  type StatusLookups,
  type TurnDetails,
} from './chat-facts.js';
import { AT_REST, LOST_CHAT, type AwayHost, type ChatStatusFacts } from './chat-status.js';
import type { ChatSummary } from '@patch/wire';
import { HostGroup } from './host-group.js';
import type { Roster } from './roster.js';
import { HeldRows } from './held-rows.js';
import { ChatFrames } from './chat-frames.js';
import { ServerEdits } from './server-edits.js';
import { SectionMoves } from './section-moves.js';

export interface ChatStateOptions {
  roster: Roster;
  logger: Pick<Logger, 'warn' | 'error'>;
  now?: () => number;
}

export class LiveChatState implements ChatState {
  private readonly rows: HeldRows;
  private readonly moves: SectionMoves;
  /** What each chat with something going on is doing: the facts its status is read from. */
  private readonly facts = new Map<string, { hostId: string; facts: ChatStatusFacts }>();
  private readonly frames: ChatFrames;
  private readonly statusListeners = new Set<(event: ChatStateEvent) => void>();
  private readonly hosts: HostGroup;
  private readonly edits: ServerEdits;
  private stopping = false;
  /** Spawns sent and not yet landed or refused, with the job each is for. */
  private readonly spawning = new Map<string, string | null>();
  /** Chats whose spawn carries a first turn the host has not yet shown. */
  private readonly starting = new Set<string>();
  private readonly syncedListeners = new Set<(hostId: string) => void>();
  private look: StatusLookups = this.owingStarts(NO_LOOKUPS);
  private readMarks: ReadMarkLookup | null = null;
  private readonly now: () => number;

  constructor(private readonly o: ChatStateOptions) {
    this.now = o.now ?? Date.now;
    this.rows = new HeldRows(o.roster, o.logger, (id) => this.facts.has(id));
    this.moves = new SectionMoves(this.now);
    this.edits = new ServerEdits({
      open: (id) => this.open(id),
      put: (next) => this.put(next),
      eventOf: (row) => this.eventOf(row, this.rows.get(row.chatId)?.turn),
      rehomed: (id, hostId) => {
        const entry = this.facts.get(id);
        if (entry) entry.hostId = hostId;
      },
      now: this.now,
    });
    this.frames = new ChatFrames({
      hosts: () => this.hosts,
      held: (id) => this.held(id),
      put: (next, turn) => this.put(next, turn),
      remove: (id) => this.remove(id),
      factsOf: (id) => this.factsOf(id),
      look: () => this.look,
      now: this.now,
      logger: o.logger,
      takeSpawnJob: (id) => {
        const jobId = this.spawning.get(id) ?? null;
        this.spawning.delete(id);
        return jobId;
      },
    });
    this.hosts = new HostGroup({
      roster: () => this.rows.landed().then(() => o.roster),
      now: this.now,
      open: (id) => this.rows.open(id),
      refresh: (id, facts, opts) => this.refresh(id, facts, opts),
      held: (id) => this.held(id),
      factsOf: (id) => this.factsOf(id),
      entries: () => this.facts.entries(),
      owed: (id) => this.look.owed(id),
      awayOf: (hostId) => this.look.awayOf(hostId),
      onHostFacts: (chatId, hostId) => this.hostFactsListeners.forEach((l) => l(chatId, hostId)),
      heard: (chatId, busy) => {
        if (busy) this.starting.delete(chatId);
      },
      synced: (hostId) => this.syncedListeners.forEach((l) => l(hostId)),
    });
  }

  /** Where status reads the queue, the accounts and the hosts; set once those exist. */
  connect(look: Partial<StatusLookups>, readMarks?: ReadMarkLookup): void {
    this.look = this.owingStarts({ ...this.look, ...look });
    if (readMarks) this.readMarks = readMarks;
  }

  private owingStarts(look: StatusLookups): StatusLookups {
    return { ...look, owed: (id) => this.starting.has(id) || look.owed(id) };
  }

  expectSpawn(chatId: string, spawn: { jobId: string | null; owesFirstTurn: boolean }): void {
    this.spawning.set(chatId, spawn.jobId);
    if (spawn.owesFirstTurn) this.starting.add(chatId);
  }

  async hostLacks(chatId: string, hostId: string, message: string): Promise<void> {
    if (this.held(chatId)?.hostId !== hostId) return;
    const facts = { ...this.factsOf(chatId), host: AT_REST, lost: message };
    await this.refresh(chatId, facts, { tell: true, own: true });
  }

  lostOnHost(chatId: string): boolean {
    return this.factsOf(chatId).lost !== null;
  }

  /** The host spoke of a chat it had said it lacks: it has it again. */
  private found(chatId: string): Promise<unknown> {
    const facts = { ...this.factsOf(chatId), lost: null };
    return this.refresh(chatId, facts, { tell: true, own: true });
  }

  onHostSynced(listener: (hostId: string) => void): () => void {
    this.syncedListeners.add(listener);
    return () => this.syncedListeners.delete(listener);
  }

  // Rows

  /** The chat's row; one on a host that is away reads that way from the moment anything opens it. */
  async open(chatId: string): Promise<ChatSummary | undefined> {
    const row = await this.rows.open(chatId);
    if (row === undefined || this.look.awayOf(row.hostId) === null) return row;
    await this.refresh(chatId, this.factsOf(chatId), { tell: true, own: true });
    return this.held(chatId);
  }

  release(chatId: string): void {
    this.rows.release(chatId);
  }

  held(chatId: string): ChatSummary | undefined {
    return this.rows.get(chatId)?.row;
  }

  stored(chatId: string): ChatSummary | undefined {
    return this.rows.get(chatId)?.stored;
  }

  onSectionsMoved(listener: (moved: readonly ChatSummary[]) => void): () => void {
    return this.moves.listen(listener);
  }

  /** Makes `next` the chat's row now, and writes it. Resolves to the row as stored, with its place in the feed. */
  private put(next: ChatSummary, turn?: TurnDetails): Promise<ChatSummary> {
    const was = this.rows.get(next.chatId);
    this.moves.note(was?.row, next);
    this.rows.hold(next.chatId, { ...was, row: next, turn: turn ?? was?.turn });
    return this.rows.write(next);
  }

  /** The server is stopping: no write starts from here, and `settled` waits for those already begun. */
  stop(): void {
    this.stopping = true;
    this.rows.stop();
  }

  /**
   * Waits for the writes already begun, and for host snapshots still being applied. Once the server is
   * stopping a snapshot's next write is dropped and never settles, so it is not waited for: that would
   * hold the stop open until the shutdown deadline.
   */
  async settled(): Promise<void> {
    await this.rows.settled();
    if (!this.stopping) await this.hosts.idle();
  }

  // What hosts report

  factsApplied(hostId: string): Promise<void> {
    return this.hosts.applied(hostId);
  }

  observe(event: WireEvent): Promise<ChatSummary | undefined> {
    if (
      (event.type === 'chat.state' || event.type === 'chat.spawned') &&
      this.lostOnHost(event.chatId)
    )
      void this.found(event.chatId);
    // A turn's end is stamped on its frame: a first turn that ended is not owed, whether or not a busy fact was ever seen.
    if (
      event.type === 'chat.state' &&
      (event.turnSummary !== undefined || event.stoppedBy !== undefined)
    )
      this.starting.delete(event.chatId);
    // A message refused for want of the chat says nothing of the spawn on its way to make it.
    if (
      event.type === 'chat.error' &&
      !(event.error.code === LOST_CHAT && event.rejectedLocalId !== undefined)
    ) {
      this.starting.delete(event.chatId);
      this.spawning.delete(event.chatId);
    }
    return this.frames.observe(event);
  }

  markApplied(from: WireEvent, to: WireEvent): void {
    this.frames.markApplied(from, to);
  }

  gate(event: WireEvent): WireEvent {
    return this.frames.gate(event);
  }

  private async remove(chatId: string): Promise<void> {
    this.readMarks?.forget(chatId);
    this.starting.delete(chatId);
    this.spawning.delete(chatId);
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
    opts: { tell: boolean; own: boolean; away?: AwayHost | null },
  ): Promise<ChatStateEvent | null> {
    const held = this.rows.get(chatId);
    if (!held) return null;
    if (isAtRest(facts)) this.facts.delete(chatId);
    else this.facts.set(chatId, { hostId: held.row.hostId, facts });
    const look =
      opts.away === undefined
        ? this.look
        : {
            ...this.look,
            awayOf: (hostId: string) =>
              hostId === held.row.hostId ? opts.away! : this.look.awayOf(hostId),
          };
    const next = withStatus(held.row, facts, look, this.now(), {
      own: opts.own,
      logger: this.o.logger,
    });
    if (next === held.row) return null;
    const event = this.eventOf(await this.put(next), held.turn);
    if (opts.tell) this.statusListeners.forEach((l) => l(event));
    return event;
  }

  async recompute(chatId: string): Promise<void> {
    if (await this.open(chatId)) {
      await this.refresh(chatId, this.factsOf(chatId), { tell: true, own: true });
    }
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

  async refuseHeldSpawn(chatId: string, message: string): Promise<ChatStateEvent | null> {
    if (!(await this.edits.releaseHeldSpawn(chatId))) return null;
    return this.markHeldExpired(chatId, message);
  }

  onStatus(listener: (event: ChatStateEvent) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  // Host group

  hostAwayChanged(hostId: string, away?: AwayHost | null): Promise<ChatStateEvent[]> {
    return this.hosts.awayChanged(hostId, away);
  }

  chatsTouchedByOutage(hostId: string): Promise<string[]> {
    return this.hosts.touchedByOutage(hostId);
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

  hostAwayKind(hostId: string): 'restarting' | 'offline' {
    return this.look.awayOf(hostId)?.kind ?? 'offline';
  }

  private readonly hostFactsListeners = new Set<(chatId: string, hostId: string) => void>();
  onHostFacts(listener: (chatId: string, hostId: string) => void): void {
    this.hostFactsListeners.add(listener);
  }

  // What the server itself changes

  rehome(chatId: string, hostId: string, folder: string): Promise<ChatStateEvent | null> {
    return this.edits.rehome(chatId, hostId, folder);
  }

  changeByPerson(chatId: string, event: WireEvent): Promise<ChatStateEvent | null> {
    return this.edits.changeByPerson(chatId, event);
  }

  setMessageCount(chatId: string, count: number): Promise<void> {
    return this.edits.setMessageCount(chatId, count);
  }

  linkContinuation(newChatId: string, oldChatId: string): Promise<ChatStateEvent[]> {
    return this.edits.linkContinuation(newChatId, oldChatId);
  }

  holdSpawn(spawn: Parameters<ChatState['holdSpawn']>[0]): Promise<ChatStateEvent> {
    return this.edits.holdSpawn(spawn);
  }

  recordSpawnLocalId(chatId: string, localId: string): Promise<void> {
    return this.edits.recordSpawnLocalId(chatId, localId);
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
    return held ? this.eventOf(held.stored ?? held.row, held.turn) : null;
  }

  private eventOf(row: ChatSummary, turn: TurnDetails | undefined): ChatStateEvent {
    return stateEventOf(row, turn, this.readMarks?.get(row.chatId));
  }
}
