// Runs snapshots on the schedule the settings give and says so, loudly, when one fails. Settings are read each
// time the timer fires, so a change takes effect without a restart.

import { join } from 'node:path';
import type { Logger } from 'pino';
import type { BackupSettings, NotifyEvent } from '@patch/wire';
import { backupRoot } from './location.js';
import { pruneSnapshots } from './retention.js';
import { takeSnapshot, type SnapshotTarget } from './snapshot.js';
import { readState, writeState, type BackupState } from './state.js';

const HOUR_MS = 3_600_000;

export interface BackupServiceDeps {
  settings(): BackupSettings;
  dataDir: string;
  databasePath: string;
  blobsPath: string;
  stateFile: string;
  log: Pick<Logger, 'info' | 'error'>;
  notify(event: NotifyEvent): Promise<void>;
  now?(): Date;
}

export class BackupService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: BackupServiceDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  start(): void {
    this.tick();
  }

  /** Resolves once a snapshot under way has finished, so nothing is left half written when the server closes. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  private tick(): void {
    const settings = this.deps.settings();
    const wait = this.dueAt(settings) - this.now().getTime();
    if (settings.enabled && wait <= 0) {
      // `run` has already recorded and announced a failure; nothing more to do with it here.
      void this.run()
        .catch(() => undefined)
        .then(() => this.arm(HOUR_MS * settings.everyHours));
    } else {
      this.arm(Math.min(Math.max(wait, 0), HOUR_MS));
    }
  }

  private arm(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => this.tick(), ms);
    this.timer.unref();
  }

  private dueAt(settings: BackupSettings): number {
    const state = readState(this.deps.stateFile, this.deps.log);
    const from = state.lastSuccessAt ?? state.firstSeenAt ?? this.startSchedule(state);
    return Date.parse(from) + settings.everyHours * HOUR_MS;
  }

  private startSchedule(state: BackupState): string {
    const firstSeenAt = this.now().toISOString();
    writeState(this.deps.stateFile, { ...state, firstSeenAt });
    return firstSeenAt;
  }

  /** One snapshot now. A failure is recorded, announced and rethrown; it is never swallowed. */
  run(): Promise<void> {
    if (this.running) return Promise.reject(new Error('a backup is already running'));
    const done = this.snapshot().finally(() => {
      this.running = null;
    });
    this.running = done;
    return done;
  }

  private async snapshot(): Promise<void> {
    const { deps } = this;
    const settings = deps.settings();
    const target: SnapshotTarget = {
      root: backupRoot(settings, deps.dataDir),
      dataDir: deps.dataDir,
      databasePath: deps.databasePath,
      blobsPath: deps.blobsPath,
    };
    try {
      const manifest = await takeSnapshot(target, this.now());
      const removed = pruneSnapshots(join(target.root, 'snapshots'), settings.keep);
      writeState(deps.stateFile, { lastSuccessAt: manifest.createdAt });
      deps.log.info({ snapshot: manifest.id, removed }, 'backup finished');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeState(deps.stateFile, {
        ...readState(deps.stateFile, deps.log),
        lastFailure: { at: this.now().toISOString(), message },
      });
      deps.log.error({ err: error }, 'backup failed');
      await deps.notify({
        type: 'notify',
        chatId: 'backup',
        priority: 'urgent',
        message: `Backup failed: ${message}`,
      });
      throw error;
    }
  }
}
