// A directory of small JSON records, one file per record. The dispatcher keeps
// its buffered, queued, held, in-flight and script-fire state this way so each
// survives a restart; this is the one place that reads, writes and removes them.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';

export class FireDir<T> {
  constructor(
    private readonly dir: string,
    private readonly logger: Pick<Logger, 'warn' | 'error'>,
    /** What a record is called in the log lines about it. */
    private readonly label: string,
    /**
     * How loudly an unreadable record is logged. A live store's record is lost data, so `error`;
     * an old record met once on import stays on disk in the retired directory, so `warn`.
     */
    private readonly unreadableLevel: 'error' | 'warn' = 'error',
  ) {}

  /** Written whole, so a crash leaves the old record or the new one, never half of one. */
  put(name: string, entry: T): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = join(this.dir, `${name}.tmp`);
    writeFileSync(tmp, `${JSON.stringify(entry)}\n`, 'utf8');
    renameSync(tmp, join(this.dir, name));
  }

  /** The record, or null when there is none. A file that cannot be read is logged and read as none. */
  read(name: string): T | null {
    const path = join(this.dir, name);
    if (!existsSync(path)) return null;
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch (err) {
      this.logger[this.unreadableLevel](
        { name, err: (err as Error).message },
        `jobs: unreadable ${this.label}`,
      );
      return null;
    }
  }

  private names(): string[] {
    // A directory nothing has been written to does not exist, and reading must not make it.
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((n) => /\.jsonl?$/.test(n))
      .sort();
  }

  /** Every readable record, by file name. An unreadable one is logged, left out and handed to `onUnreadable`. */
  list(onUnreadable?: (name: string) => void): Array<{ name: string; entry: T }> {
    const out: Array<{ name: string; entry: T }> = [];
    for (const name of this.names()) {
      const entry = this.read(name);
      if (entry !== null) out.push({ name, entry });
      else onUnreadable?.(name);
    }
    return out;
  }

  /** Removes the records `stale` names, and any that cannot be read. */
  sweep(stale: (entry: T) => boolean): void {
    for (const name of this.names()) {
      const entry = this.read(name);
      if (entry !== null && !stale(entry)) continue;
      this.logger.warn({ name }, `jobs: ${this.label} is stale or unreadable, removing`);
      this.remove(name);
    }
  }

  /** Whether the file is gone afterwards; a failure is logged, and the caller decides what it means. */
  remove(name: string): boolean {
    try {
      rmSync(join(this.dir, name), { force: true });
      return true;
    } catch (err) {
      this.logger.error(
        { name, err: (err as Error).message },
        `jobs: could not remove ${this.label}`,
      );
      return false;
    }
  }
}
