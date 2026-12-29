// The one place fires are written: a directory `fires/` with a file per live
// fire, and indexes of ids over it so no event ever lists the directory. The
// directory is read once, at boot.

import type { Logger } from 'pino';
import { chatKey, scopeOf, TRANSITIONS, type Fire, type LiveFire } from './fire.js';
import { FireDir } from './fire-dir.js';
import { restoredState } from './rules.js';

/** What an index knows of a fire without reading its record. */
export interface Item {
  at: number;
  jobId: string;
  scope: string;
  hostId: string | null;
  trigger: Fire['trigger'];
}

type Key = string | null;

/** Ids by key, each key's oldest-due first, ties in the order they came. A key exists only while it has an id. */
export class Group {
  private readonly by = new Map<Key, { list: Array<[string, Item]>; at: Map<string, number> }>();

  size(key: Key): number {
    return this.by.get(key)?.list.length ?? 0;
  }

  keys(): Key[] {
    return [...this.by.keys()];
  }

  /** The first `n` of a key, oldest first. */
  take(key: Key, n = Number.POSITIVE_INFINITY): Array<[string, Item]> {
    return this.by.get(key)?.list.slice(0, n) ?? [];
  }

  /** Puts the id where its due time says: at the end when it is the latest, which is nearly always. */
  add(key: Key, id: string, item: Item): void {
    let held = this.by.get(key);
    if (!held) this.by.set(key, (held = { list: [], at: new Map() }));
    held.at.set(id, item.at);
    held.list.splice(search(held.list, item.at, false), 0, [id, item]);
  }

  delete(key: Key, id: string): void {
    const held = this.by.get(key);
    const at = held?.at.get(id);
    if (!held || at === undefined) return;
    held.at.delete(id);
    let i = search(held.list, at, true);
    while (held.list[i]?.[0] !== id) i += 1;
    held.list.splice(i, 1);
    if (held.list.length === 0) this.by.delete(key);
  }
}

/** The index of the first entry due at `at` (`atOrAfter`), or after it. */
function search(list: Array<[string, Item]>, at: number, atOrAfter: boolean): number {
  let [lo, hi] = [0, list.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const due = (list[mid] as [string, Item])[1].at;
    if (atOrAfter ? due < at : due <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** What a scope or a job holds and is held to. */
export interface Counts {
  limit: number | undefined;
  queued: number;
  slots: number;
}

const isLive = (f: Fire): f is LiveFire => f.state !== 'held' && f.state !== 'unanswered';
export const nameOf = (id: string): string => `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;

export class FireStore {
  private readonly dir: FireDir<Fire>;
  readonly held = new Group();
  readonly queued = new Group();
  readonly queuedOfJob = new Group();
  /** Waiting for a host, by host and by job; `unmarked` is those whose outage is not yet announced. */
  readonly waiting = new Group();
  readonly waitingOfJob = new Group();
  readonly unmarked = new Group();
  /** Inputs waiting for the creation of their chat, by chat. */
  readonly waitingChat = new Group();
  /** Sent, by host; `unacked` is the chat fires among them. */
  readonly sent = new Group();
  readonly unacked = new Group();
  /** A sent spawn under `chat:<chatId>`, a sent input under `local:<localId>`. */
  readonly sentAs = new Group();
  /** Slots, by chat, by scope and by job. */
  readonly slots = new Group();
  readonly slotsOfScope = new Group();
  readonly slotsOfJob = new Group();
  /** A scope's limit lives as long as a fire does in it. */
  private readonly limits = new Map<string, { limit: number | undefined; live: number }>();
  private restoredFires: LiveFire[] = [];
  /** Sent fires whose answer died with the last process and that hold nothing: each needs a row before it goes. */
  private readonly unconfirmed: LiveFire[] = [];
  private readonly restoredByHost = new Map<Key, Set<string>>();
  private readonly lateHosts = new Set<Key>();
  /** Where each fire is indexed, so it can leave them without its record being readable. */
  private readonly placed = new Map<string, { item: Item; keys: Array<[Group, Key]> }>();

  /** `seed` is written first, so the one read below sees it. */
  constructor(
    path: string,
    private readonly logger: Pick<Logger, 'warn' | 'error'>,
    seed: Fire[] = [],
    /** Told when an indexed fire's record cannot be read: it is already out of the indexes. */
    private readonly onLost: (id: string, item: Item) => void = () => undefined,
  ) {
    this.dir = new FireDir<Fire>(path, logger, 'fire');
    for (const f of seed) this.dir.put(nameOf(f.id), f);
    this.load();
  }

  private load(): void {
    const fires: Fire[] = [];
    for (const { name, entry } of this.dir.list()) {
      const state = entry.state === 'held' ? 'held' : restoredState(entry);
      if (state === null) {
        this.unconfirmed.push(entry as LiveFire);
        continue;
      }
      const restored = state === entry.state ? entry : ({ ...entry, state } as LiveFire);
      if (restored !== entry) this.dir.put(name, restored);
      fires.push(restored);
    }
    fires.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    for (const f of fires) {
      this.add(f, { persist: false, restored: true });
      if (f.state === 'held') continue;
      if (f.state === 'waiting_host' && f.lateNotified === true)
        this.lateHosts.add(f.delivery.hostId);
      if (f.state === 'unanswered' || f.slot) this.restoredFires.push(f);
      if (f.state === 'running') {
        const set = this.restoredByHost.get(f.delivery.hostId) ?? new Set<string>();
        this.restoredByHost.set(f.delivery.hostId, set.add(f.id));
      }
    }
  }

  /** A fire's latest record, or undefined once it has settled. */
  get(id: string): Fire | undefined {
    const f = this.dir.read(nameOf(id)) ?? undefined;
    const item = this.placed.get(id)?.item;
    if (f === undefined && item !== undefined) {
      this.leave(id);
      this.dir.remove(nameOf(id));
      this.logger.error(
        { fireId: id, jobId: item.jobId },
        "jobs: a live fire's record cannot be read",
      );
      this.onLost(id, item);
    }
    return f;
  }

  /** A new fire. Its limit is the scope's from now on. */
  add(f: Fire, opts: { persist?: boolean; restored?: boolean } = {}): void {
    if (opts.persist !== false) this.dir.put(nameOf(f.id), f);
    this.enter(f);
    if (!isLive(f)) return;
    const held = this.limits.get(scopeOf(f)) ?? { limit: undefined, live: 0 };
    held.live += 1;
    if (f.limit !== undefined || opts.restored !== true) held.limit = f.limit;
    this.limits.set(scopeOf(f), held);
  }

  /** Moves a fire to its next record, along an allowed transition. */
  update(old: LiveFire, patch: Partial<LiveFire>): LiveFire {
    const next = { ...old, ...patch } as LiveFire;
    if (next.state !== old.state && !TRANSITIONS[old.state].includes(next.state)) {
      throw new Error(`fire ${old.id} cannot go from ${old.state} to ${next.state}`);
    }
    this.dir.put(nameOf(old.id), next);
    this.leave(old.id);
    this.enter(next);
    if (!isLive(next)) this.endLimits(old);
    return next;
  }

  /** Whether the record is gone; a record that will not go is left for the caller to stop on. */
  remove(f: Fire): boolean {
    if (!this.dir.remove(nameOf(f.id))) return false;
    this.leave(f.id);
    if (isLive(f)) this.endLimits(f);
    return true;
  }

  private endLimits(f: LiveFire): void {
    const held = this.limits.get(scopeOf(f));
    if (held && --held.live <= 0) this.limits.delete(scopeOf(f));
  }

  /** Every index a fire in this record belongs to. */
  private membership(f: Fire): Array<[Group, Key]> {
    if (f.state === 'held') return [[this.held, f.jobId]];
    if (f.state === 'unanswered') return [];
    const host = f.delivery.hostId;
    const out: Array<[Group, Key]> = [];
    if (f.state === 'queued') out.push([this.queued, scopeOf(f)], [this.queuedOfJob, f.jobId]);
    if (f.state === 'waiting_host') {
      out.push([this.waiting, host], [this.waitingOfJob, f.jobId]);
      if (f.lateNotified !== true) out.push([this.unmarked, host]);
    }
    if (f.state === 'waiting_chat' && f.delivery.kind === 'chat')
      out.push([this.waitingChat, f.delivery.chatId]);
    if (f.state === 'sent') {
      const d = f.delivery;
      if (host !== null) out.push([this.sent, host]);
      if (d.kind === 'chat') {
        out.push([this.sentAs, d.sentAs === 'spawn' ? `chat:${d.chatId}` : `local:${d.localId}`]);
        if (host !== null) out.push([this.unacked, host]);
      }
    }
    if (f.slot) {
      out.push(
        [this.slots, chatKey(f)],
        [this.slotsOfScope, scopeOf(f)],
        [this.slotsOfJob, f.jobId],
      );
    }
    return out;
  }

  private enter(f: Fire): void {
    const item = {
      at: f.state === 'held' ? f.createdAt : (f.sentAt ?? f.createdAt),
      jobId: f.jobId,
      scope: scopeOf(f),
      hostId: f.state === 'held' ? null : f.delivery.hostId,
      trigger: f.trigger,
    };
    const keys = this.membership(f);
    for (const [group, key] of keys) group.add(key, f.id, item);
    this.placed.set(f.id, { item, keys });
  }

  private leave(id: string): void {
    for (const [group, key] of this.placed.get(id)?.keys ?? []) group.delete(key, id);
    this.placed.delete(id);
  }

  scope(key: string): Counts {
    return {
      limit: this.limits.get(key)?.limit,
      queued: this.queued.size(key),
      slots: this.slotsOfScope.size(key),
    };
  }

  job(jobId: string): Omit<Counts, 'limit'> {
    return { queued: this.queuedOfJob.size(jobId), slots: this.slotsOfJob.size(jobId) };
  }

  /** The limit was removed from the job under fires already in its scopes. */
  clearLimit(jobId: string): void {
    for (const [, item] of this.queuedOfJob.take(jobId)) {
      const held = this.limits.get(item.scope);
      if (held) held.limit = undefined;
    }
  }

  /** The fire sent as a spawn of this chat, or as an input with this `localId`, that no one has answered. */
  findSent(by: { chatId: string } | { localId: string }): string | undefined {
    const key = 'chatId' in by ? `chat:${by.chatId}` : `local:${by.localId}`;
    return this.sentAs.take(key, 1)[0]?.[0];
  }

  /** The fires holding a slot with a chat or script on this host. */
  slotsOnHost(hostId: string): string[] {
    return this.slots
      .keys()
      .flatMap((key) => this.slots.take(key))
      .filter(([, item]) => item.hostId === hostId)
      .map(([id]) => id);
  }

  /** The running fires the last process left on this host, and those of no host, handed over once. */
  takeRestoredOn(hostId: string): string[] {
    const out: string[] = [];
    for (const key of [hostId, null]) {
      out.push(...(this.restoredByHost.get(key) ?? []));
      this.restoredByHost.delete(key);
    }
    return out;
  }

  /** What the restart left that needs a deadline: slot holders and unanswered scripts. Handed over once. */
  takeRestored(): LiveFire[] {
    const out = this.restoredFires;
    this.restoredFires = [];
    return out;
  }

  /** Hands each fire the restart left unconfirmed to `settle`, which writes what became of it; the record goes after. */
  settleUnconfirmed(settle: (f: LiveFire) => void): void {
    for (const f of this.unconfirmed.splice(0)) {
      settle(f);
      this.dir.remove(nameOf(f.id));
    }
  }

  /** Hosts whose outage was announced before the last restart. */
  announcedHosts(): Key[] {
    return [...this.lateHosts];
  }
}
