import { readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { CallRecord } from '@patch/wire';
import { writeFileAtomicSync } from '../atomicWrite.js';

/**
 * The calls this host holds, kept so a restart finds them again. A call's record
 * can be rebuilt (surfaces redial and the host opens a new session), so unlike the
 * chat store this one never takes the host down: a file it cannot read is logged and
 * the host starts with no calls, and a write that fails is logged and the next change tries again.
 */
export class CallStore {
  constructor(
    private readonly path: string,
    private readonly log: Logger,
  ) {}

  load(): CallRecord[] {
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log.error(
          { err: (err as Error).message, path: this.path },
          'calls: cannot read the call file; starting with no calls',
        );
      }
      return [];
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      this.log.error(
        { err: (err as Error).message, path: this.path },
        'calls: the call file is corrupt; starting with no calls',
      );
      return [];
    }
    if (!Array.isArray(raw)) {
      this.log.error(
        { path: this.path },
        'calls: the call file is not a list; starting with no calls',
      );
      return [];
    }
    return raw.flatMap((item) => {
      const parsed = CallRecord.safeParse(item);
      if (parsed.success) return [parsed.data];
      this.log.error(
        { path: this.path, issues: parsed.error.issues.length },
        'calls: dropped an unreadable call record',
      );
      return [];
    });
  }

  save(records: readonly CallRecord[]): void {
    try {
      writeFileAtomicSync(this.path, JSON.stringify(records));
    } catch (err) {
      this.log.error(
        { err: (err as Error).message, path: this.path },
        'calls: cannot write the call file; the calls will not survive a restart',
      );
    }
  }
}
