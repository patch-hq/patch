// Tells an app that something about its items changed: a POST to its update
// address that names the items and carries nothing else, so the app reads them
// with its key and a forged or repeated one does no harm.

import type { Logger } from 'pino';
import type { AppItemState } from '@patch/wire';
import type { ChatSubscriptions } from '../pending-work.js';
import type { Roster } from '../roster.js';
import { isAway, stateOf } from './state.js';
import type { AppItemStore, StoredItem } from './store.js';
import type { AppTasks } from './tasks.js';

const LOOK_MS = 2_000;
const TIMEOUT_MS = 10_000;
const RETRY_MS = [2_000, 15_000, 60_000, 300_000];
const PAGE = 500;

export interface AppUpdatesDeps {
  store: AppItemStore;
  roster: Pick<Roster, 'get' | 'feedPosition' | 'changedSince'>;
  subscriptions: ChatSubscriptions;
  tasks: Pick<AppTasks, 'refresh' | 'settled'>;
  logger: Logger;
  now: () => number;
  fetch?: typeof fetch;
  lookMs?: number;
  retryMs?: readonly number[];
}

export class AppUpdates {
  private readonly errors = new Map<string, string>();
  /** The state each item was last seen in, by its ref. */
  private readonly states = new Map<string, AppItemState>();
  /** Items each app is still to be told of. */
  private readonly owed = new Map<string, Set<string>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private look: NodeJS.Timeout | undefined;
  private feed = 0;
  private stopped = false;

  constructor(private readonly o: AppUpdatesDeps) {}

  /** Apps are told of every item once, since what changed while the server was down is not known. */
  async start(): Promise<void> {
    this.feed = await this.o.roster.feedPosition();
    try {
      for (const app of this.o.store.apps()) {
        for (const item of this.o.store.items(app.id)) this.changed(app.id, item.id);
      }
    } catch (err) {
      this.o.logger.error({ err: (err as Error).message }, 'app items: no updates are sent');
      return;
    }
    this.next();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.look);
    for (const t of this.timers.values()) clearTimeout(t);
  }

  errorOf(appId: string): string | undefined {
    return this.errors.get(appId);
  }

  forget(appId: string): void {
    clearTimeout(this.timers.get(appId));
    this.timers.delete(appId);
    this.owed.delete(appId);
    this.errors.delete(appId);
  }

  changed(appId: string, itemId: string): void {
    // Whatever state its chat is seen in next is news: one that worked and ended between two looks has changed too.
    const ref = this.o.store.find(appId, itemId)?.ref;
    if (ref !== undefined) this.states.delete(ref);
    void this.o.tasks.refresh(appId, itemId);
    this.owe(appId, itemId);
  }

  private owe(appId: string, itemId: string): void {
    const app = this.o.store.apps().find((a) => a.id === appId);
    if (app?.updateUrl === undefined || this.stopped) return;
    const items = this.owed.get(appId) ?? new Set();
    items.add(itemId);
    this.owed.set(appId, items);
    if (!this.timers.has(appId)) this.send(appId, 0, 0);
  }

  /** What a chat waits for changed, which its row does not show. */
  chatMoved(chatId: string): void {
    for (const item of this.itemsOf(chatId)) this.changed(item.appId, item.id);
  }

  /** A chat's record grew. Its agent's last words, and the end of its turn, can come after its row says it is at rest. */
  async chatWritten(chatId: string): Promise<void> {
    for (const { appId, id } of this.itemsOf(chatId)) {
      if (await this.o.tasks.refresh(appId, id)) this.owe(appId, id);
    }
  }

  private itemsOf(chatId: string): StoredItem[] {
    try {
      return this.o.store.itemsOfChat(chatId);
    } catch (err) {
      this.o.logger.error({ err: (err as Error).message, chatId }, 'app items: no update is sent');
      return [];
    }
  }

  private next(): void {
    if (this.stopped) return;
    this.look = setTimeout(() => {
      void this.readChats()
        .catch((err: unknown) =>
          this.o.logger.error({ err: (err as Error).message }, 'app items: reading chats failed'),
        )
        .finally(() => this.next());
    }, this.o.lookMs ?? LOOK_MS);
    this.look.unref();
  }

  /** Reads the chats that changed since the last look, and tells the apps whose item changed state. */
  private async readChats(): Promise<void> {
    for (;;) {
      const rows = await this.o.roster.changedSince(this.feed, PAGE);
      for (const row of rows) {
        const items = this.o.store.itemsOfChat(row.chatId);
        if (items.length === 0) continue;
        const facts = {
          now: this.o.now(),
          subscriptions: this.o.subscriptions.ofChat(row.chatId),
        };
        for (const item of items) {
          const state = stateOf(item, row, facts);
          if (!isAway(row)) this.o.store.seen(item, state);
          const stands = await this.o.tasks.refresh(item.appId, item.id);
          if (this.states.get(item.ref) === state && !stands) continue;
          this.owe(item.appId, item.id);
          this.states.set(item.ref, state);
        }
      }
      const last = rows.at(-1)?.feedPos;
      if (last !== undefined) this.feed = last;
      if (rows.length < PAGE || last === undefined) return;
    }
  }

  private send(appId: string, attempt: number, wait: number): void {
    const timer = setTimeout(() => void this.deliver(appId, attempt), wait);
    timer.unref();
    this.timers.set(appId, timer);
  }

  private async deliver(appId: string, attempt: number): Promise<void> {
    // The app reads as soon as it is told.
    await this.o.tasks.settled();
    const app = this.o.store.apps().find((a) => a.id === appId);
    const items = [...(this.owed.get(appId) ?? [])];
    if (app?.updateUrl === undefined || items.length === 0 || this.stopped) {
      this.timers.delete(appId);
      return;
    }
    this.owed.delete(appId);
    let failed: string | undefined;
    try {
      const res = await (this.o.fetch ?? fetch)(app.updateUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'items.changed', items }),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await res.body?.cancel();
      if (!res.ok) failed = `answered ${res.status}`;
    } catch (err) {
      const { message, cause } = err as Error;
      failed = cause instanceof Error ? `${message}: ${cause.message}` : message;
    }
    if (this.stopped || !this.o.store.apps().some((a) => a.id === appId)) return;
    if (failed === undefined) {
      this.errors.delete(appId);
      if (this.owed.has(appId)) this.send(appId, 0, 0);
      else this.timers.delete(appId);
      return;
    }
    this.errors.set(appId, failed);
    this.o.logger.warn({ app: app.name, attempt, failed }, 'app items: update not delivered');
    const wait = (this.o.retryMs ?? RETRY_MS)[attempt];
    if (wait === undefined) {
      this.timers.delete(appId);
      return;
    }
    const owed = this.owed.get(appId) ?? new Set();
    for (const id of items) owed.add(id);
    this.owed.set(appId, owed);
    this.send(appId, attempt + 1, wait);
  }
}
