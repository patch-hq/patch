// Push notifications (spec/01 § Reading chats over A2A): tells each address an app gave for a task how the task now
// stands. What is owed is counted in the write that records the change, so a server that stops loses none of it.

import type { Logger } from 'pino';
import { publicFetch } from '@patch/wire/public-fetch';
import type { AppItemStore } from '../app-items/store.js';
import type { AppTasks } from '../app-items/tasks.js';
import type { ReadTask } from '../app-items/tasks-ops.js';
import type { Database } from '../db/database.js';
import { decrypt, encrypt } from '../secrets-key/index.js';
import { A2aError, type PushConfig } from './protocol.js';
import { A2A_PUSH, type PushRow } from './push-ops.js';

const TIMEOUT_MS = 15_000;
const RETRY_MS = [2_000, 15_000, 60_000, 300_000];
/** An address answers with a status; what else it says is not read past this. */
const ANSWER_MAX = 64 * 1024;
const PER_TASK = 10;

export interface PushNoticesDeps {
  db: Pick<Database, 'read' | 'write'>;
  store: AppItemStore;
  tasks: Pick<AppTasks, 'get'>;
  /** Locks each config: it carries the app's credentials. */
  key: () => Buffer;
  shown: (task: ReadTask) => object;
  idGenerator: () => string;
  logger: Logger;
  fetch?: typeof publicFetch;
  retryMs?: readonly number[];
}

type Given = Omit<PushConfig, 'id'> & { id?: string | undefined };

export class PushNotices {
  /** Configs being told now, or waiting to try again, by their key. */
  private readonly telling = new Map<string, NodeJS.Timeout | null>();
  /** Of those, the ones whose task changed since they last looked. */
  private readonly changedSince = new Set<string>();
  private stopped = false;

  constructor(private readonly o: PushNoticesDeps) {}

  async create(appId: string, given: Given): Promise<PushConfig> {
    await this.taskOf(appId, given.taskId);
    const config: PushConfig = { ...given, id: given.id ?? this.o.idGenerator() };
    const kept = await this.o.db.write(A2A_PUSH.put, {
      ...keyOf(appId, config.taskId, config.id),
      sealed: encrypt(this.o.key(), JSON.stringify(config)),
      most: PER_TASK,
    });
    if (!kept) {
      throw new A2aError('INVALID_PARAMS', `A task has at most ${PER_TASK} notification configs`);
    }
    return config;
  }

  async get(appId: string, taskId: string, configId: string): Promise<PushConfig> {
    const row = await this.row(keyOf(appId, taskId, configId));
    if (!row) throw new A2aError('TASK_NOT_FOUND', 'No such notification config');
    return this.opened(row);
  }

  async list(appId: string, taskId: string): Promise<PushConfig[]> {
    await this.taskOf(appId, taskId);
    const ask = { appId, taskId, n: PER_TASK };
    const rows = JSON.parse(await this.o.db.read(A2A_PUSH.ofTask, ask)) as PushRow[];
    return rows.map((row) => this.opened(row));
  }

  /** Done twice, it has been done. */
  async drop(appId: string, taskId: string, configId: string): Promise<void> {
    await this.taskOf(appId, taskId);
    await this.o.db.write(A2A_PUSH.drop, keyOf(appId, taskId, configId));
  }

  /** Tells every address that was still owed something when the server stopped. */
  async start(): Promise<void> {
    this.tellAll(JSON.parse(await this.o.db.read(A2A_PUSH.owed, null)) as PushRow[]);
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.telling.values()) if (timer) clearTimeout(timer);
  }

  /** A task was recorded anew. */
  async changed(appId: string, taskId: string): Promise<void> {
    const ask = { appId, taskId, n: PER_TASK };
    this.tellAll(JSON.parse(await this.o.db.read(A2A_PUSH.ofTask, ask)) as PushRow[]);
  }

  private tellAll(rows: PushRow[]): void {
    for (const row of rows) {
      const name = JSON.stringify([row.taskId, row.configId]);
      if (row.owed === 0) continue;
      if (this.telling.has(name)) {
        this.changedSince.add(name);
        continue;
      }
      this.telling.set(name, null);
      void this.tell(name, keyOf(row.appId, row.taskId, row.configId), 0);
    }
  }

  /** One config at a time has one request out, so what it is told is never older than what it was told before. */
  private async tell(name: string, key: ReturnType<typeof keyOf>, attempt: number): Promise<void> {
    let failed: unknown;
    try {
      for (;;) {
        this.changedSince.delete(name);
        const row = this.stopped ? null : await this.row(key);
        const task = row && row.owed > 0 ? await this.o.tasks.get(key.appId, key.taskId) : null;
        if (!row || !task || !this.mayRead(key.appId)) {
          if (this.changedSince.has(name) && !this.stopped) continue;
          this.telling.delete(name);
          return;
        }
        await this.post(this.opened(row), task);
        await this.o.db.write(A2A_PUSH.told, { ...key, owed: row.owed });
      }
    } catch (err) {
      failed = err;
    }
    const wait = this.stopped ? undefined : (this.o.retryMs ?? RETRY_MS)[attempt];
    const { appId, taskId } = key;
    this.o.logger.warn({ err: failed, appId, taskId, attempt }, 'a2a push: not delivered');
    if (wait === undefined) {
      this.telling.delete(name);
      return;
    }
    const timer = setTimeout(() => void this.tell(name, key, attempt + 1), wait);
    timer.unref();
    this.telling.set(name, timer);
  }

  private async post(config: PushConfig, task: ReadTask): Promise<void> {
    const { url, token, authentication: auth } = config;
    const res = await (this.o.fetch ?? publicFetch)(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/a2a+json',
          ...(auth ? { authorization: `${auth.scheme} ${auth.credentials ?? ''}`.trim() } : {}),
          ...(token !== undefined ? { 'x-a2a-notification-token': token } : {}),
        },
        body: JSON.stringify({ task: this.o.shown(task) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      ANSWER_MAX,
    );
    if (!res.ok) throw new Error(`${new URL(url).origin} answered ${res.status}`);
  }

  private mayRead(appId: string): boolean {
    return this.o.store.apps().some((a) => a.id === appId && a.usesA2a === true);
  }

  private async taskOf(appId: string, taskId: string): Promise<void> {
    if (!(await this.o.tasks.get(appId, taskId))) {
      throw new A2aError('TASK_NOT_FOUND', 'No such task');
    }
  }

  private async row(key: ReturnType<typeof keyOf>): Promise<PushRow | null> {
    return JSON.parse(await this.o.db.read(A2A_PUSH.one, key)) as PushRow | null;
  }

  private opened({ sealed }: PushRow): PushConfig {
    return JSON.parse(decrypt(this.o.key(), sealed, 'a notification config')) as PushConfig;
  }
}

const keyOf = (appId: string, taskId: string, configId: string) => ({ appId, taskId, configId });
