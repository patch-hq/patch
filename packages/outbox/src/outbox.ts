// The outbox (spec/12 § Guaranteed input delivery, § Offline). Everything a person does that has to reach
// the server is stored before anything else happens to it, sent in order per lane, and removed when it is
// taken. A chat turn goes over the socket and is taken when the host acknowledges its localId. Any other
// change is one request that carries an absolute value, so sending it twice does no harm. What is stored is
// all there is: `resume()` after a restart rebuilds every lane from storage.

import type { AttachmentRef, ChatInputEvent } from '@patch/wire';
import {
  NOT_SENT_IN_AN_HOUR,
  chatInputEvent,
  expiresAt,
  filesOnChat,
  isExpired,
  Refused,
  TryLater,
  laneOf,
  statsOf,
  type ChangeEntry,
  type OutboxChange,
  type OutboxEntry,
  type OutboxFile,
  type OutboxTurn,
  type QueueEntry,
  type QueueStats,
} from './entry.js';

/** Changes in flight at once, so a link coming back after a long outage does not open a request per lane. */
export const CHANGES_IN_FLIGHT = 6;

export interface OutboxStorage {
  set(key: string, value: string): void | Promise<void>;
  delete(key: string): void | Promise<void>;
  /** Every stored [key, value] whose key starts with `prefix`. */
  entries(prefix: string): [string, string][] | Promise<[string, string][]>;
}

export interface OutboxPorts {
  storage: OutboxStorage;
  /** A stored value could not be read on `resume()`. It stays in storage, untouched; tell the user. */
  corrupt(key: string, error: Error): void;
  /** Move the files of `entry.draftId` onto the chat; the refs of those already uploaded, by key. */
  promote(entry: OutboxEntry, signal: AbortSignal): Promise<Record<string, AttachmentRef>>;
  /** Holds while the link or the host is away; `signal` ends the hold, for this and `promote`. */
  upload(entry: OutboxEntry, file: OutboxFile, signal: AbortSignal): Promise<AttachmentRef>;
  /** Throws while there is no link; the entry is sent again by `reconnected`. */
  send(event: ChatInputEvent, entry: OutboxEntry): void;
  /**
   * Sends one change and resolves once the server has taken it; rejects with the reason the server
   * refused it. A request with no answer is not a rejection: it holds, and `signal` ends the hold.
   */
  sendChange(entry: ChangeEntry, signal: AbortSignal): Promise<void>;
  /** The entry has left the outbox: drop what the surface kept for it (blobs). */
  release?(entry: OutboxEntry): void | Promise<void>;
  /** A storage write or delete failed. It belongs to its own entry; the outbox goes on. Defaults to the console. */
  writeFailed?(error: Error): void;
  now?: () => number;
}

export interface ChangeInput {
  name: string;
  lane: string;
  body: unknown;
  /** The change's id when the device already chose one (a new chat's id): the server dedupes on it. */
  localId?: string;
  /** Replaces the waiting change of this name in the lane: the value is absolute, so only the last matters. */
  replaces?: boolean;
  /** Not something the person did (a draft kept on the server): it is held and sent like any change, but not counted among what waits or is not sent. */
  background?: boolean;
}

const PREFIX = 'outbox/';
const storageKey = (lane: string, localId: string): string => `${PREFIX}${lane}/${localId}`;
const mapKey = (lane: string, localId: string): string => `${lane}\0${localId}`;

let counter = 0;
const nextAt = (now: number): number => now * 1000 + (++counter % 1000);
const nextId = (prefix: string, now: number): string =>
  `${prefix}-${now.toString(36)}-${counter}-${Math.random().toString(36).slice(2, 6)}`;

export class Outbox {
  /** What ends the send of each change being sent. */
  private readonly holds = new Map<string, AbortController>();
  /** Each lane's entries by localId, so a lane is read without scanning the rest. */
  private readonly lanes = new Map<string, Map<string, QueueEntry>>();
  /** The one entry per lane that has been handed over and awaits its ack or answer. */
  private readonly inFlight = new Map<string, string>();
  /** Turns whose files are on their way to the chat, each with what ends its hold: the turn leaving, or its hour. */
  private readonly preparing = new Map<string, AbortController>();
  /** Changes the server could not take yet: held, with nothing sent, until `reconnected` says the link or their host changed. */
  private readonly parked = new Set<string>();
  private readonly listeners = new Set<(change: OutboxChange) => void>();
  private readonly changesWaiting: ChangeEntry[] = [];
  private changesActive = 0;
  private loaded = false;
  private readonly loadedWaiters: (() => void)[] = [];
  private writes: Promise<void> = Promise.resolve();
  private version = 0;

  constructor(private readonly ports: OutboxPorts) {}

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  subscribe(listener: (change: OutboxChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Changes on every emitted change: the snapshot a store compares. */
  snapshotVersion(): number {
    return this.version;
  }

  get(lane: string, localId: string): QueueEntry | undefined {
    return this.lanes.get(lane)?.get(localId);
  }

  /** The chat turn `localId` of chat `chatId`, if it is still here. */
  turn(chatId: string, localId: string): OutboxEntry | undefined {
    const entry = this.get(chatId, localId);
    return entry?.kind === 'turn' ? entry : undefined;
  }

  turns(): OutboxEntry[] {
    return this.list().filter((e): e is OutboxEntry => e.kind === 'turn');
  }

  /** What goes before `localId` in its lane, earliest first: it is sent only once these are gone. */
  ahead(lane: string, localId: string): QueueEntry[] {
    const own = this.get(lane, localId);
    if (!own) return [];
    return [...(this.lanes.get(lane)?.values() ?? [])]
      .filter((e) => e.at < own.at)
      .sort((a, b) => a.at - b.at);
  }

  /** The entries of one lane, in no order, read without scanning the rest. */
  inLane(lane: string): QueueEntry[] {
    return [...(this.lanes.get(lane)?.values() ?? [])];
  }

  list(): QueueEntry[] {
    return [...this.lanes.values()].flatMap((lane) => [...lane.values()]);
  }

  /**
   * What is held because it cannot go now (everything while the link is down, else what was parked), what is
   * not sent, and when the next hour ends. An entry in flight for a moment is none of these.
   */
  stats(linkUp: boolean): QueueStats {
    return statsOf(
      this.list(),
      this.now(),
      (e) => !linkUp || this.parked.has(mapKey(laneOf(e), e.localId)),
    );
  }

  private add(entry: QueueEntry): void {
    const lane = laneOf(entry);
    let entries = this.lanes.get(lane);
    if (!entries) this.lanes.set(lane, (entries = new Map()));
    entries.set(entry.localId, entry);
  }

  private drop(entry: QueueEntry): void {
    const lane = laneOf(entry);
    const entries = this.lanes.get(lane);
    entries?.delete(entry.localId);
    this.parked.delete(mapKey(lane, entry.localId));
    // An entry that leaves the outbox leaves the queue for a slot with it: nothing is sent that is not here.
    const at = this.changesWaiting.indexOf(entry as ChangeEntry);
    if (at !== -1) this.changesWaiting.splice(at, 1);
    if (entries?.size === 0) this.lanes.delete(lane);
  }

  private async store(entry: QueueEntry): Promise<void> {
    this.add(entry);
    this.emit({ type: 'upsert', entry });
    try {
      await this.persist(entry);
    } catch (err) {
      this.drop(entry);
      this.emit({ type: 'remove', lane: laneOf(entry), localId: entry.localId, delivered: false });
      throw err;
    }
  }

  /**
   * The turn is stored before this resolves; a storage failure rejects and leaves nothing behind. A `localId` the caller
   * derived names the turn: pressing again while it is still here sends that one again rather than storing a second.
   */
  async enqueue(turn: OutboxTurn, localId?: string): Promise<string> {
    if (localId !== undefined && this.turn(turn.chatId, localId)) {
      this.retry(turn.chatId, localId);
      return localId;
    }
    const now = this.now();
    const entry: OutboxEntry = {
      ...turn,
      kind: 'turn',
      localId: localId ?? nextId('m', now),
      at: nextAt(now),
      promoted: turn.draftId === undefined || turn.files.length === 0,
    };
    await this.store(entry);
    this.start(entry);
    return entry.localId;
  }

  /** The change is stored before this resolves; a storage failure rejects and leaves nothing behind. */
  async submit(input: ChangeInput): Promise<string> {
    const now = this.now();
    if (input.replaces) this.dropWaiting(input.lane, input.name);
    const entry: ChangeEntry = {
      kind: 'change',
      name: input.name,
      lane: input.lane,
      body: input.body,
      ...(input.background ? { background: true as const } : {}),
      localId: input.localId ?? nextId('c', now),
      at: nextAt(now),
    };
    await this.store(entry);
    this.pump(entry.lane);
    return entry.localId;
  }

  /** A change of this name that has not been handed over is what the new one supersedes. */
  private dropWaiting(lane: string, name: string): void {
    for (const e of [...(this.lanes.get(lane)?.values() ?? [])]) {
      if (e.kind === 'change' && e.name === name && this.inFlight.get(lane) !== e.localId) {
        this.settle(e, false);
      }
    }
  }

  /** Reload every stored entry and restart its lane. The only restart path. A failed turn gets another go; a blocked or refused one waits for the user. An unreadable value is reported and left in storage; the rest resume. */
  async resume(): Promise<void> {
    try {
      await this.reload();
    } finally {
      this.loaded = true;
      for (const wake of this.loadedWaiters.splice(0)) wake();
    }
  }

  /** True once `resume` has finished: what was stored is here to be read. */
  isResumed(): boolean {
    return this.loaded;
  }

  /** Resolves when `resume` has finished; a surface that must not judge by the outbox before then waits on it. */
  resumed(): Promise<void> {
    return this.loaded
      ? Promise.resolve()
      : new Promise((resolve) => this.loadedWaiters.push(resolve));
  }

  private async reload(): Promise<void> {
    const stored: QueueEntry[] = [];
    for (const [key, value] of await this.ports.storage.entries(PREFIX)) {
      try {
        stored.push({ kind: 'turn', ...(JSON.parse(value) as object) } as QueueEntry);
      } catch (err) {
        console.error(`outbox: stored entry ${key} is unreadable and was not resumed`, err);
        this.ports.corrupt(key, err as Error);
      }
    }
    stored.sort((a, b) => a.at - b.at);
    for (const entry of stored) {
      if (entry.failure?.stage !== 'blocked' && !entry.failure?.refused) delete entry.failure;
      this.add(entry);
      this.emit({ type: 'upsert', entry });
    }
    for (const entry of stored) if (!entry.failure) this.start(entry);
  }

  /** The host took it (`chat.input_ack`, `chat.queued`). A repeat is a no-op. */
  ack(lane: string, localId: string): void {
    const entry = this.get(lane, localId);
    if (entry) this.settle(entry, true);
  }

  /** The chat refused turn `localId` (`chat.error` naming it): it is not sent, for `message`, until the user sends it again or discards it. False when the outbox holds no such turn. */
  refuse(lane: string, localId: string, message: string, detail?: string): boolean {
    const entry = this.turn(lane, localId);
    if (entry) this.fail(entry, 'send', message, detail, true);
    return entry !== undefined;
  }

  /** The host could not take turn `localId` now: it is held, hour still running, until its host returns or the link comes back. */
  tryLater(lane: string, localId: string): void {
    const entry = this.turn(lane, localId);
    if (entry && this.inFlight.get(lane) === localId) this.park(entry);
  }

  /** The server greeted us: everything held goes, and each lane's turn awaiting an answer is sent again, since the server's buffer is gone. The host dedups on localId. */
  reconnected(): void {
    this.hostReturned(() => true);
    for (const [lane, localId] of [...this.inFlight]) {
      const entry = this.turn(lane, localId);
      if (entry && !isExpired(entry, this.now())) this.transmit(entry);
    }
  }

  /** A host is back: only what is held for the lanes `only` accepts goes. What is in flight is not sent again. */
  hostReturned(only: (lane: string) => boolean): void {
    for (const key of [...this.parked]) {
      const [lane] = key.split('\0') as [string];
      if (!only(lane)) continue;
      this.parked.delete(key);
      this.pump(lane);
    }
  }

  release(lane: string, localId: string): void {
    const entry = this.get(lane, localId);
    if (entry?.kind !== 'turn' || !entry.held) return;
    entry.held = false;
    this.changed(entry);
    this.pump(lane);
  }

  /** A pre-send check refused the turn. It stays with its files until the user retries it anyway or discards it. */
  block(lane: string, localId: string, message: string): void {
    const entry = this.get(lane, localId);
    if (entry) this.fail(entry, 'blocked', message);
  }

  /**
   * Send an entry again. A turn the server has not answered goes again under the same id, which the server and the host dedup;
   * one that is not sent also gets a new hour. Retrying a blocked turn sends it anyway. A change ahead of a turn that was
   * not sent goes again with it: the turn cannot go without it, and nothing beside the turn shows it.
   */
  retry(lane: string, localId: string): void {
    const entry = this.get(lane, localId);
    if (!entry) return;
    if (entry.kind === 'turn') {
      for (const e of this.ahead(lane, localId)) {
        if (e.kind === 'change') this.retry(lane, e.localId);
      }
    }
    const stuck = entry.failure !== undefined || isExpired(entry, this.now());
    if (!stuck && entry.kind === 'change') return;
    if (entry.kind === 'turn' && entry.failure?.stage === 'blocked') delete entry.held;
    if (stuck) {
      delete entry.failure;
      entry.sentAgainAt = this.now();
    }
    this.parked.delete(mapKey(lane, localId));
    this.changed(entry);
    if (entry.kind === 'turn' && this.inFlight.get(lane) === localId) this.transmit(entry);
    else this.start(entry);
  }

  /** Drop an entry that was never delivered (discard, or a refused hook check). A new chat that is discarded takes the rest of its lane with it: those belong to a chat that will not exist. */
  discard(lane: string, localId: string): void {
    const entry = this.get(lane, localId);
    if (!entry) return;
    if (entry.kind === 'change' && entry.name === 'chat.spawn') {
      for (const other of [...(this.lanes.get(lane)?.values() ?? [])]) {
        if (other !== entry) this.settle(other, false);
      }
    }
    this.settle(entry, false);
  }

  /** A turn's files go onto its chat, so a turn into a new chat starts once the chat exists. */
  private start(entry: QueueEntry): void {
    if (entry.kind === 'change') this.pump(entry.lane);
    else if (!this.spawning(entry.chatId)) void this.prepare(entry);
  }

  private spawning(lane: string): boolean {
    for (const e of this.lanes.get(lane)?.values() ?? []) {
      if (e.kind === 'change' && e.name === 'chat.spawn') return true;
    }
    return false;
  }

  /** Move draft files onto the chat and upload the rest, in parallel. */
  private async prepare(entry: OutboxEntry): Promise<void> {
    const key = mapKey(entry.chatId, entry.localId);
    if (this.preparing.has(key)) return;
    const hold = new AbortController();
    this.preparing.set(key, hold);
    const timer = this.endAt(entry, hold);
    let sentAgain = false;
    const isGone = (): boolean => this.get(entry.chatId, entry.localId) !== entry;
    try {
      if (!entry.promoted) {
        const refs = await this.ports.promote(entry, hold.signal);
        for (const f of entry.files) f.ref ??= refs[f.key];
        entry.promoted = true;
        await this.persist(entry);
        if (isGone()) return;
        this.emit({ type: 'upsert', entry });
      }
      const results = await Promise.allSettled(
        entry.files
          .filter((f) => !f.ref)
          .map(async (f) => {
            f.ref = await this.ports.upload(entry, f, hold.signal);
            await this.persist(entry);
            if (!isGone()) this.emit({ type: 'upsert', entry });
          }),
      );
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason;
    } catch (err) {
      if (isGone()) return;
      if (!hold.signal.aborted) {
        this.fail(
          entry,
          'upload',
          (err as Error).message,
          err instanceof Refused ? err.detail : undefined,
        );
        return;
      }
      if (isExpired(entry, this.now())) return;
      sentAgain = true;
    } finally {
      clearTimeout(timer);
      this.preparing.delete(key);
    }
    if (sentAgain) return this.prepare(entry);
    this.pump(entry.chatId);
  }

  /** Hand over the first entry of the lane, once nothing is awaiting an answer. An entry past its hour is not sent, and an entry that is not sent holds everything behind it until it is sent again or discarded. */
  private pump(lane: string): void {
    if (this.inFlight.has(lane)) return;
    const head = this.headOf(lane);
    if (!head || head.failure || !isReady(head)) return;
    if (this.parked.has(mapKey(lane, head.localId)) && !isExpired(head, this.now())) return;
    if (isExpired(head, this.now())) return;
    this.parked.delete(mapKey(lane, head.localId));
    this.inFlight.set(lane, head.localId);
    if (head.kind === 'turn') this.transmit(head);
    else this.sendChange(head);
  }

  private headOf(lane: string): QueueEntry | undefined {
    let head: QueueEntry | undefined;
    for (const e of this.lanes.get(lane)?.values() ?? []) if (!head || e.at < head.at) head = e;
    return head;
  }

  private transmit(entry: OutboxEntry): void {
    try {
      this.ports.send(chatInputEvent(entry), entry);
    } catch {
      return;
    }
    entry.handedAt = this.now();
    this.changed(entry);
  }

  /** Ends `hold` when the entry's hour does; an entry with no end has no timer. */
  private endAt(
    entry: QueueEntry,
    hold: AbortController,
  ): ReturnType<typeof setTimeout> | undefined {
    const at = expiresAt(entry);
    return Number.isFinite(at)
      ? setTimeout(() => hold.abort(), Math.max(0, at - this.now()))
      : undefined;
  }

  private sendChange(entry: ChangeEntry): void {
    if (this.changesActive >= CHANGES_IN_FLIGHT) {
      this.changesWaiting.push(entry);
      return;
    }
    this.changesActive += 1;
    const hold = new AbortController();
    this.holds.set(mapKey(entry.lane, entry.localId), hold);
    const timer = this.endAt(entry, hold);
    this.ports.sendChange(entry, hold.signal).then(
      () => this.finishChange(entry, timer, null),
      (err: Error) =>
        this.finishChange(
          entry,
          timer,
          hold.signal.aborted ? new Refused(NOT_SENT_IN_AN_HOUR) : err,
        ),
    );
  }

  private finishChange(
    entry: ChangeEntry,
    timer: ReturnType<typeof setTimeout> | undefined,
    failure: Error | null,
  ): void {
    clearTimeout(timer);
    this.holds.delete(mapKey(entry.lane, entry.localId));
    this.changesActive -= 1;
    if (this.get(entry.lane, entry.localId) === entry) {
      if (failure === null) this.settle(entry, true);
      else if (failure instanceof TryLater) this.park(entry);
      else
        this.fail(
          entry,
          'send',
          failure.message,
          failure instanceof Refused ? failure.detail : undefined,
        );
    }
    const next = this.changesWaiting.shift();
    if (next) this.sendChange(next);
  }

  /** Not refused, only not taken: it waits, with its hour still running, for `hostReturned` or the next `reconnected`. */
  private park(entry: QueueEntry): void {
    delete entry.handedAt;
    this.parked.add(mapKey(laneOf(entry), entry.localId));
    if (this.inFlight.get(laneOf(entry)) === entry.localId) this.inFlight.delete(laneOf(entry));
    this.changed(entry);
  }

  private markFailed(
    entry: QueueEntry,
    stage: NonNullable<QueueEntry['failure']>['stage'],
    message: string,
    detail?: string,
    refused = false,
  ): void {
    entry.failure = {
      stage,
      message,
      ...(detail !== undefined ? { detail } : {}),
      ...(refused ? { refused: true as const } : {}),
    };
    if (this.inFlight.get(laneOf(entry)) === entry.localId) this.inFlight.delete(laneOf(entry));
    this.emit({ type: 'failed', entry });
    this.persistQuietly(entry);
  }

  private fail(
    entry: QueueEntry,
    stage: NonNullable<QueueEntry['failure']>['stage'],
    message: string,
    detail?: string,
    refused = false,
  ): void {
    this.markFailed(entry, stage, message, detail, refused);
    this.pump(laneOf(entry));
  }

  private settle(entry: QueueEntry, delivered: boolean): void {
    const lane = laneOf(entry);
    this.drop(entry);
    this.preparing.get(mapKey(lane, entry.localId))?.abort();
    // A change gone from the outbox (discarded, or answered some other way) stops being sent, and frees its place.
    this.holds.get(mapKey(lane, entry.localId))?.abort();
    if (this.inFlight.get(lane) === entry.localId) this.inFlight.delete(lane);
    this.emit({ type: 'remove', lane, localId: entry.localId, delivered });
    if (entry.kind === 'change' && entry.name === 'chat.spawn') {
      for (const e of this.lanes.get(lane)?.values() ?? []) {
        if (e.kind === 'turn' && !e.failure) void this.prepare(e);
      }
    }
    // The delete is queued behind earlier writes of the same entry; what the surface kept for a turn (blobs) is let go
    // off that queue, so a slow release never holds up another lane's save.
    this.queueWrite(async () => {
      await this.ports.storage.delete(storageKey(lane, entry.localId));
      if (entry.kind === 'turn') {
        void Promise.resolve()
          .then(() => this.ports.release?.(entry))
          .catch((e: unknown) => this.reportWrite(e));
      }
    }).catch((e: unknown) => this.reportWrite(e));
    this.pump(lane);
  }

  private changed(entry: QueueEntry): void {
    this.emit({ type: 'upsert', entry });
    this.persistQuietly(entry);
  }

  /** Writes happen in order. A failure rejects its own write only; the next one starts clean. */
  private queueWrite(op: () => void | Promise<void>): Promise<void> {
    const write = this.writes.then(op);
    this.writes = write.catch(() => undefined);
    return write;
  }

  private reportWrite(e: unknown): void {
    const error = e instanceof Error ? e : new Error(String(e));
    if (this.ports.writeFailed) this.ports.writeFailed(error);
    else console.error('[outbox] storage write failed:', error);
  }

  private persist(entry: QueueEntry): Promise<void> {
    const lane = laneOf(entry);
    return this.queueWrite(() =>
      this.get(lane, entry.localId) === entry
        ? this.ports.storage.set(storageKey(lane, entry.localId), JSON.stringify(entry))
        : undefined,
    );
  }

  /** A save nobody awaits: its failure is said, not lost. */
  private persistQuietly(entry: QueueEntry): void {
    this.persist(entry).catch((e: unknown) => this.reportWrite(e));
  }

  private emit(change: OutboxChange): void {
    this.version += 1;
    for (const l of this.listeners) l(change);
  }
}

function isReady(entry: QueueEntry): boolean {
  if (entry.kind === 'change') return true;
  return filesOnChat(entry) && !entry.held;
}
