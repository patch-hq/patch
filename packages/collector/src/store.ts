import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { TelemetryBatch } from '@patch/wire';
import {
  MAX_COUNT,
  MAX_DAYS_AHEAD,
  MAX_ENGINES_PER_BATCH,
  MAX_INSTALLS_PER_DAY,
} from './limits.js';
import { addBatch, emptyDay, type DayTotals } from './totals.js';

export const RETENTION_DAYS = 90;

/**
 * Day totals on disk, one file per day, written atomically. The day's set of
 * hashed install ids lives beside it only for that day and is deleted the day
 * after, so what stays is totals. A corrupt file is an error naming the file:
 * this store is the only copy of the numbers.
 */
export class TotalsStore {
  constructor(
    private readonly dir: string,
    private readonly today: () => string,
  ) {
    mkdirSync(dir, { recursive: true });
  }

  private file(day: string, ext: 'json' | 'seen'): string {
    return join(this.dir, `${day}.${ext}`);
  }

  private read<T>(path: string, fresh: () => T): T {
    if (!existsSync(path)) return fresh();
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch (err) {
      throw new Error(`${path} is unreadable: ${(err as Error).message}`);
    }
  }

  private write(path: string, value: unknown): void {
    writeFileSync(`${path}.tmp`, JSON.stringify(value));
    renameSync(`${path}.tmp`, path);
  }

  /** Why this batch is not one to store, in words; null when it is. */
  refusal(batch: TelemetryBatch): string | null {
    const latest = new Date(Date.parse(this.today()) + MAX_DAYS_AHEAD * 86_400_000)
      .toISOString()
      .slice(0, 10);
    if (batch.day > latest) return `the day ${batch.day} has not happened yet`;
    if (Object.keys(batch.engines).length > MAX_ENGINES_PER_BATCH) return 'too many engines';
    const { calls, dictations, updates } = batch;
    const counts = [
      batch.osMajor,
      batch.crashes,
      calls.started,
      calls.completed,
      ...Object.values(calls.failed),
      ...Object.values(calls.timeToFirstReply),
      ...Object.values(calls.length),
      ...Object.values(dictations),
      ...Object.values(updates),
      ...Object.values(batch.engines),
    ];
    return counts.some((n) => n > MAX_COUNT) ? `a count is over ${MAX_COUNT}` : null;
  }

  /** Adds the batch into its day; `false` when the day already counts as many installs as it may. */
  record(batch: TelemetryBatch): boolean {
    const day = batch.day;
    const hash = createHash('sha256').update(`${day}:${batch.installId}`).digest('hex');
    const seen = this.read<string[]>(this.file(day, 'seen'), () => []);
    const newInstall = !seen.includes(hash);
    if (newInstall && seen.length >= MAX_INSTALLS_PER_DAY) return false;
    if (newInstall) this.write(this.file(day, 'seen'), [...seen, hash]);
    const totals = this.read<DayTotals>(this.file(day, 'json'), () => emptyDay(day));
    addBatch(totals, batch, newInstall);
    this.write(this.file(day, 'json'), totals);
    this.prune();
    return true;
  }

  days(): DayTotals[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => this.read<DayTotals>(join(this.dir, f), () => emptyDay(f.slice(0, 10))));
  }

  /** Drops totals older than the retention, and the hashed ids of every day before today. */
  prune(): void {
    const today = this.today();
    const cutoff = new Date(Date.parse(today) - RETENTION_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    for (const f of readdirSync(this.dir)) {
      const day = f.slice(0, 10);
      if ((f.endsWith('.json') && day < cutoff) || (f.endsWith('.seen') && day < today)) {
        rmSync(join(this.dir, f));
      }
    }
  }
}
