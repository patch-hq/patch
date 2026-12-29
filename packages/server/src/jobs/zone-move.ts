// Jobs follow the account's time zone. A job's schedule and run window are written in a zone, and one
// made in the account's zone means "my morning": when the account moves from A to B, the jobs in A
// move with it (spec/08 § Time zone). Jobs in any other zone were chosen to be there and stay.
//
// The zone the jobs were last brought to is kept beside them. That is what makes the move safe if the
// server dies halfway: nothing is decided from memory, so the next start sees the account in B and the
// jobs recorded in A, and carries on. A job already moved no longer matches A, so it is never moved twice.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { writeAtomic } from '../shared-settings/store.js';

export interface ZoneMovable {
  moveZone(from: string, to: string): number;
}

export class JobZone {
  private readonly path: string;

  constructor(
    dataDir: string,
    private readonly jobs: ZoneMovable,
    private readonly logger: Logger,
  ) {
    this.path = join(dataDir, 'job-zone.json');
  }

  /** The zone the jobs were last brought to; null before any is known, which is also an unreadable file. */
  private recorded(): string | null {
    if (!existsSync(this.path)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as { zone?: unknown };
      if (typeof parsed.zone !== 'string' || parsed.zone === '') throw new Error('no zone');
      return parsed.zone;
    } catch (err) {
      this.logger.error(
        { path: this.path, err: (err as Error).message },
        'job zone: record unreadable, jobs will not be moved until the account zone is next known',
      );
      return null;
    }
  }

  /**
   * Call at start and whenever settings change, with the account's zone as it is now ('' while it
   * has never been set). The first zone ever known moves nothing: there is nothing it moved from.
   */
  follow(zone: string): void {
    if (zone === '') return;
    const was = this.recorded();
    if (was === zone) return;
    if (was !== null) {
      const moved = this.jobs.moveZone(was, zone);
      this.logger.info(
        { from: was, to: zone, moved },
        'job zone: jobs moved with the account zone',
      );
    }
    // Only once every job is across: a move cut short is not recorded, so it is finished next time.
    writeAtomic(this.path, `${JSON.stringify({ zone })}\n`);
  }
}
