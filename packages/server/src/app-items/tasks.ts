// The app tasks of an account (spec/01 § Reading chats over A2A): each item's rounds of work, brought up to date
// when something happens in its chat, so reading them is a page of an index and never a look at the chats.

import type { Logger } from 'pino';
import { trackOf } from '../agent-reads.js';
import type { Database } from '../db/database.js';
import type { ChatSubscriptions } from '../pending-work.js';
import type { RecordedWork, RecordStore } from '../record-store.js';
import type { Roster } from '../roster.js';
import { roundOf } from './rounds.js';
import { stateOf } from './state.js';
import type { AppItemStore } from './store.js';
import {
  APP_TASKS,
  type ReadTask,
  type StoredTask,
  type TaskCursor,
  type TaskQuery,
} from './tasks-ops.js';

export interface AppTasksDeps {
  db: Pick<Database, 'read' | 'write'>;
  store: AppItemStore;
  roster: Pick<Roster, 'get'>;
  records: Pick<RecordStore, 'work'>;
  subscriptions: ChatSubscriptions;
  idGenerator: () => string;
  now: () => number;
  logger: Logger;
}

export interface TaskPage {
  tasks: ReadTask[];
  more: boolean;
  total: number;
}

/** Takes the task each time it is recorded, and null when it can no longer be read. */
type Watcher = (task: ReadTask | null) => void;

const NO_RECORD: RecordedWork = { turn: null, said: null, through: -1 };

/** Everything a task's status says but its message. */
const standing = (t: StoredTask): string =>
  JSON.stringify([t.taskId, t.state, t.ended, t.reason, t.offline]);

export class AppTasks {
  /** Changes run one at a time, so each is worked out from the one before it. */
  private last: Promise<unknown> = Promise.resolve();
  /** Looks that have not begun, which a further change to the same item is part of. */
  private readonly waiting = new Map<string, Promise<boolean>>();

  private readonly watchers = new Map<Watcher, { appId: string; itemId: string; taskId: string }>();

  private readonly recorded = new Set<(appId: string, taskId: string) => void>();

  private stopped = false;

  constructor(private readonly o: AppTasksDeps) {}

  /** Brings an item's task up to date. Resolves to whether it stands differently, a new message alone aside. */
  refresh(appId: string, itemId: string): Promise<boolean> {
    const key = JSON.stringify([appId, itemId]);
    const held = this.waiting.get(key);
    if (held) return held;
    const look = this.next(() => {
      this.waiting.delete(key);
      return this.look(appId, itemId);
    }).catch((err: unknown) => {
      this.o.logger.error({ err, appId, itemId }, 'app tasks: not brought up to date');
      return false;
    });
    this.waiting.set(key, look);
    return look;
  }

  /** Forgets an item's tasks, or all of an app's, and then runs `also`: no look comes between the two. */
  forget(appId: string, itemId: string | null, also: () => void): Promise<void> {
    return this.next(async () => {
      await this.o.db.write(APP_TASKS.forget, { appId, itemId });
      this.endWatches(appId, itemId);
      also();
    });
  }

  /** Resolves once every change so far is in. */
  async settled(): Promise<void> {
    await this.last;
  }

  async get(appId: string, taskId: string): Promise<ReadTask | null> {
    await this.settled();
    return this.read(appId, taskId);
  }

  /** Newest status first. */
  async page(query: TaskQuery & { after: TaskCursor | null; limit: number }): Promise<TaskPage> {
    await this.settled();
    return JSON.parse(await this.o.db.read(APP_TASKS.page, query)) as TaskPage;
  }

  /** Resolves once the look under way is done; those waiting are dropped, and every item is looked at on the next start. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.settled();
    for (const watcher of [...this.watchers.keys()]) this.endWatch(watcher);
  }

  /** Hears of each task as it is recorded. */
  onRecorded(listener: (appId: string, taskId: string) => void): void {
    this.recorded.add(listener);
  }

  /** A task as it stands, and every change to it after that in order. Null when the app has no such task. */
  watch(
    appId: string,
    taskId: string,
    watcher: Watcher,
  ): Promise<{ task: ReadTask; stop: () => void } | null> {
    return this.next(async () => {
      const task = this.stopped ? null : await this.read(appId, taskId);
      if (task === null) return null;
      this.watchers.set(watcher, { appId, itemId: task.itemId, taskId });
      return { task, stop: () => void this.watchers.delete(watcher) };
    });
  }

  /** Ends the watches on an item's tasks, or on all of an app's. */
  endWatches(appId: string, itemId: string | null): void {
    for (const [watcher, on] of [...this.watchers]) {
      if (on.appId === appId && (itemId === null || on.itemId === itemId)) this.endWatch(watcher);
    }
  }

  private endWatch(watcher: Watcher): void {
    this.watchers.delete(watcher);
    watcher(null);
  }

  private async read(appId: string, taskId: string): Promise<ReadTask | null> {
    return JSON.parse(await this.o.db.read(APP_TASKS.get, { appId, taskId })) as ReadTask | null;
  }

  private async tellWatchers(appId: string, taskId: string): Promise<void> {
    const on = [...this.watchers].filter(([, w]) => w.taskId === taskId);
    if (on.length === 0) return;
    const task = await this.read(appId, taskId);
    for (const [watcher] of on) watcher(task);
  }

  private next<T>(run: () => Promise<T>): Promise<T> {
    const result = this.last.then(run);
    this.last = result.catch(() => undefined);
    return result;
  }

  private async look(appId: string, itemId: string): Promise<boolean> {
    const { db, store, roster, records, subscriptions, now } = this.o;
    const tied = this.stopped ? undefined : store.find(appId, itemId);
    if (!tied) return false;
    const { chatId } = tied;
    const held = JSON.parse(
      await db.read(APP_TASKS.latest, { appId, itemId }),
    ) as StoredTask | null;
    // Tied to another chat since: what was done in the last one is no longer the app's to see.
    const moved = held !== null && held.chatId !== chatId;
    if (moved) {
      await db.write(APP_TASKS.forget, { appId, itemId });
      this.endWatches(appId, itemId);
    }
    const last = moved || held === null ? undefined : held;

    const row = await roster.get(chatId);
    const work = row
      ? await records.work(chatId, {
          turnId: row.chatStatus?.lastEnd?.turnId,
          branchId: row.activeBranchId,
          ...trackOf(row),
        })
      : NO_RECORD;
    const item = store.find(appId, itemId);
    if (item?.chatId !== chatId) return false;
    const state = stateOf(item, row, { now: now(), subscriptions: subscriptions.ofChat(chatId) });
    const round = roundOf(last, last?.statusAt ?? 0, { item, row, state, work });
    if (round === null) return false;
    const same = last !== undefined && last.ended === null;
    const task: StoredTask = {
      ...round,
      taskId: same ? last.taskId : this.o.idGenerator(),
      appId,
      itemId,
      chatId,
      round: same ? last.round : (last?.round ?? 0) + 1,
      statusAt: last?.statusAt ?? 0,
    };
    const stands = last === undefined || standing(task) !== standing(last);
    if (!stands && task.said === last.said) return false;
    const { statusAt: _was, ...put } = task;
    await db.write(APP_TASKS.put, { ...put, now: now() });
    await this.tellWatchers(appId, task.taskId);
    for (const listener of this.recorded) listener(appId, task.taskId);
    return stands;
  }
}
