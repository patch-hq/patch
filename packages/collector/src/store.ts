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

  record(batch: TelemetryBatch): void {
    const day = batch.day;
    const hash = createHash('sha256').update(`${day}:${batch.installId}`).digest('hex');
    const seen = this.read<string[]>(this.file(day, 'seen'), () => []);
    const newInstall = !seen.includes(hash);
    if (newInstall) this.write(this.file(day, 'seen'), [...seen, hash]);
    const totals = this.read<DayTotals>(this.file(day, 'json'), () => emptyDay(day));
    addBatch(totals, batch, newInstall);
    this.write(this.file(day, 'json'), totals);
    this.prune();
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
