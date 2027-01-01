// A chat's subscriptions and watches (spec/08 § Subscriptions, § Chat watches): the chat, what it
// listens on, a filter, and the line it gave for what it waits for. A watch is the same record
// with an end time. Not jobs: a request that matches one is delivered straight to its chat, with
// no gate, run window, queue or run log. One small file each at `<dataDir>/subscriptions/<id>.json`.
//
// A record ends when its chat is archived or deleted, when its end time passes, or when what it
// listens on goes. The store learns the first from the chat registry, which says when chats move,
// and keeps one timer, for the nearest end time.

import type { OutsideAccess } from '@patch/wire/jobs';
import type { Logger } from 'pino';
import { DEFAULT_FIRE_BUDGET } from '@patch/wire/jobs';
import { FIRE_BUDGET_WINDOW_MS } from '../../edge/limits.js';
import { FireDir } from '../fire-dir.js';

export interface Subscription {
  id: string;
  chatId: string;
  /** Exactly one of these. */
  address?: string;
  group?: string;
  filter: string | null;
  /** The one line the chat gave for what it waits for. */
  line: string;
  expiresAt?: number;
  createdAt: number;
  outsideAccess?: OutsideAccess;
  /** What the grant was given for; a record changed by a server that does not check it loses the grant. */
  grantedFor?: string;
  /** When each request delivered in the last hour arrived, counted against the fire budget. */
  starts?: number[];
  /** A restricted turn set it up or changed it: its deliveries are restricted whatever is granted. */
  restricted?: true;
}

export type ChatStatus = 'active' | 'archived' | 'errored' | 'deleted';

export interface SubscriptionStoreOptions {
  dir: string;
  logger: Logger;
  nowMs: () => number;
}

/** What a subscription's grant is for: what it listens on, what it lets through and what it says. */
const granted = (s: Subscription): string =>
  JSON.stringify([s.chatId, s.address ?? null, s.group ?? null, s.filter, s.line]);

export class SubscriptionStore {
  private readonly files: FireDir<Subscription>;
  private readonly cache = new Map<string, Subscription>();
  private readonly listeners = new Set<(chatId: string) => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly o: SubscriptionStoreOptions) {
    this.files = new FireDir<Subscription>(o.dir, o.logger, 'subscription');
    for (const { entry } of this.files.list()) {
      if (entry.outsideAccess !== undefined && entry.grantedFor !== granted(entry)) {
        o.logger.warn({ id: entry.id }, 'subscription: changed elsewhere, grant ignored');
        delete entry.outsideAccess;
      }
      this.cache.set(entry.id, entry);
    }
    this.arm();
  }

  close(): void {
    clearTimeout(this.timer);
  }

  list(): Subscription[] {
    return [...this.cache.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): Subscription | undefined {
    return this.cache.get(id);
  }

  ofChat(chatId: string): Subscription[] {
    return this.list().filter((s) => s.chatId === chatId);
  }

  /** What listens on an address: its own, and those on the groups it is in. */
  onAddress(addressId: string, groupIds: readonly string[] = []): Subscription[] {
    return this.list().filter(
      (s) => s.address === addressId || (s.group !== undefined && groupIds.includes(s.group)),
    );
  }

  onGroup(groupId: string): Subscription[] {
    return this.list().filter((s) => s.group === groupId);
  }

  /** Hear each chat that gains or loses one. */
  onMoved(listener: (chatId: string) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private moved(chatId: string): void {
    for (const listener of this.listeners) listener(chatId);
  }

  put(sub: Subscription): void {
    const { grantedFor: _was, ...rest } = sub;
    const next: Subscription =
      rest.outsideAccess !== undefined ? { ...rest, grantedFor: granted(rest) } : rest;
    this.files.put(`${next.id}.json`, next);
    const isNew = !this.cache.has(next.id);
    this.cache.set(next.id, next);
    this.arm();
    if (isNew) this.moved(next.chatId);
  }

  remove(id: string): boolean {
    const sub = this.cache.get(id);
    if (!sub) return false;
    this.cache.delete(id);
    this.files.remove(`${id}.json`);
    this.arm();
    this.moved(sub.chatId);
    return true;
  }

  /**
   * Count a request that is about to be delivered against the fire budget, and
   * say whether it may be. The count is on the record, so a restart keeps it.
   */
  spend(id: string): 'ok' | 'over' | 'gone' {
    const sub = this.cache.get(id);
    if (!sub) return 'gone';
    const now = this.o.nowMs();
    const starts = (sub.starts ?? []).filter((ts) => ts > now - FIRE_BUDGET_WINDOW_MS);
    if (starts.length >= DEFAULT_FIRE_BUDGET) return 'over';
    this.put({ ...sub, starts: [...starts, now] });
    return 'ok';
  }

  /** Ends what its time has ended. */
  private sweep(): void {
    const now = this.o.nowMs();
    for (const sub of this.list()) {
      if (sub.expiresAt === undefined || sub.expiresAt > now) continue;
      this.remove(sub.id);
      this.o.logger.info({ id: sub.id, chatId: sub.chatId, why: 'expired' }, 'subscription: ended');
    }
    this.arm();
  }

  /** Ends what its chat has ended: the chat was archived or deleted. */
  chatEnded(chatId: string, status: 'archived' | 'deleted'): void {
    for (const sub of this.ofChat(chatId)) {
      this.remove(sub.id);
      this.o.logger.info({ id: sub.id, chatId, why: `chat ${status}` }, 'subscription: ended');
    }
  }

  private arm(): void {
    clearTimeout(this.timer);
    const next = Math.min(
      ...this.list().flatMap((s) => (s.expiresAt === undefined ? [] : [s.expiresAt])),
    );
    if (!Number.isFinite(next)) return;
    // Past the platform's longest timer, it is armed again when that one fires.
    this.timer = setTimeout(
      () => this.sweep(),
      Math.min(Math.max(next - this.o.nowMs(), 0), 2 ** 31 - 1),
    );
    this.timer.unref();
  }
}
