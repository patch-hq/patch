// The full-access grants of jobs, kept beside the job files rather than in them: a server from
// before the grant existed does not load a job holding a field it does not know (spec/08 § Outside
// content). Each grant is tied to what was granted, so a job changed by anything but this store,
// an older server or an edit of the file, has none.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OutsideAccess, type Job } from '@patch/wire/jobs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { writeAtomic } from '../shared-settings/store.js';

/**
 * The fields of a job that change neither what a fire runs, what it is told (its name included: it
 * labels the fire), nor what reaches it. Every other field, one added later included, drops the
 * grant when anyone but a person changes it.
 */
const KEEPS_GRANT: ReadonlySet<string> = new Set([
  'enabled',
  'group',
  'archived',
  'concurrency',
  // Retired; a job saved with it keeps its grant.
  'timeoutMinutes',
  'fireBudget',
  'window',
  'oneOff',
  // Retired; a job saved with it keeps its grant.
  'wakeHost',
  'ownerChatId',
  'expiresAt',
  'expiredAt',
  'problem',
  'createdAt',
  'updatedAt',
  'outsideAccess',
  // It only takes tools away.
  'disabledTools',
]);

/** The part of a job a grant is for, as text that does not depend on the order of its keys. */
export function grantedWork(job: Job): string {
  const work = Object.fromEntries(Object.entries(job).filter(([field]) => !KEEPS_GRANT.has(field)));
  return JSON.stringify(work, (_key, value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

const fingerprint = (job: Job): string =>
  createHash('sha256').update(grantedWork(job)).digest('hex');

const Grants = z.record(z.object({ access: OutsideAccess, of: z.string() }).strict());

export class JobGrants {
  private readonly path: string;
  private grants: z.infer<typeof Grants> = {};

  constructor(
    dataDir: string,
    private readonly logger: Logger,
  ) {
    this.path = join(dataDir, 'outside-access.json');
    if (!existsSync(this.path)) return;
    try {
      this.grants = Grants.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (err) {
      // No grant is the safe reading: every job is restricted until a person grants it again.
      logger.error({ path: this.path, err }, 'job grants: unreadable, so no job has full access');
    }
  }

  /** The job as this store holds it: with its grant, if it is still what was granted. */
  apply(job: Job): Job {
    const { outsideAccess: _inFile, ...rest } = job;
    const grant = this.grants[job.id];
    if (!grant) return rest;
    if (grant.of === fingerprint(rest)) return { ...rest, outsideAccess: grant.access };
    this.logger.warn({ jobId: job.id }, 'job grants: the job was changed elsewhere, grant ignored');
    return rest;
  }

  /** Keep what a job about to be written says of its grant. */
  record(job: Job): void {
    const before = this.grants[job.id];
    if (job.outsideAccess === undefined) {
      if (before) this.forget(job.id);
      return;
    }
    const of = fingerprint(job);
    if (before?.access === job.outsideAccess && before.of === of) return;
    this.grants[job.id] = { access: job.outsideAccess, of };
    this.save();
  }

  forget(id: string): void {
    if (!this.grants[id]) return;
    delete this.grants[id];
    this.save();
  }

  /** Drop the grants of jobs that have no file among `files`. */
  keepOnly(files: string[]): void {
    const present = new Set(files);
    for (const id of Object.keys(this.grants)) {
      if (!present.has(`${id}.json`)) this.forget(id);
    }
  }

  private save(): void {
    writeAtomic(this.path, `${JSON.stringify(this.grants, null, 2)}\n`);
  }
}
