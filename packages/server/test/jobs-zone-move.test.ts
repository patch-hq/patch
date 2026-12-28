// spec/08 § Time zone: jobs in the account's zone move with it.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { CronScheduler } from '../src/jobs/cron.js';
import { JobStore } from '../src/jobs/store.js';
import type { Job } from '../src/jobs/types.js';
import { JobZone } from '../src/jobs/zone-move.js';

const logger = pino({ level: 'silent' });
type Body = Parameters<JobStore['create']>[0];

const LONDON = 'Europe/London';
const TOKYO = 'Asia/Tokyo';
const PARIS = 'Europe/Paris';

describe('jobs follow the account time zone', () => {
  let dir: string;
  let store: JobStore;
  let zone: JobZone;
  const open = (): JobStore => new JobStore({ dataDir: dir, logger, watch: false });

  const cronIn = (timezone: string | undefined, extra: Partial<Body> = {}): Job =>
    store.create({
      name: `cron ${timezone ?? 'none'}`,
      trigger: { type: 'cron', expression: '0 9 * * *', ...(timezone ? { timezone } : {}) },
      action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
      ...extra,
    } as Body);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-zone-'));
    store = open();
    zone = new JobZone(dir, store, logger);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const tz = (id: string): unknown => {
    const j = store.get(id)!;
    return 'timezone' in j.trigger ? j.trigger.timezone : undefined;
  };

  it('moves schedules and windows in the old zone, and leaves every other zone alone', () => {
    zone.follow(LONDON);
    const here = cronIn(LONDON);
    const there = cronIn(TOKYO);
    const recurring = store.create({
      name: 'weekly',
      trigger: {
        type: 'recurrence',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        timezone: LONDON,
        line: 'every Monday',
      },
      action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
    } as Body);
    const windowed = cronIn(TOKYO, { window: { start: '09:00', end: '17:00', timezone: LONDON } });
    const hook = store.create({
      name: 'hook',
      trigger: { type: 'webhook', check: { type: 'none' } },
      action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
      window: { start: '09:00', end: '17:00', timezone: LONDON },
    } as Body);

    zone.follow(PARIS);

    expect(tz(here.id)).toBe(PARIS);
    expect(tz(there.id)).toBe(TOKYO);
    expect(tz(recurring.id)).toBe(PARIS);
    // A job can be in one zone for its schedule and another for its window.
    expect(tz(windowed.id)).toBe(TOKYO);
    expect(store.get(windowed.id)?.window?.timezone).toBe(PARIS);
    expect(store.get(hook.id)?.window?.timezone).toBe(PARIS);
    // Nothing else about the job changed.
    expect(store.get(here.id)).toMatchObject({ name: here.name, action: here.action });
  });

  it('the first zone ever set moves nothing', () => {
    const other = cronIn(TOKYO);
    const bare = cronIn(undefined);
    zone.follow('');
    zone.follow(LONDON);
    expect(tz(other.id)).toBe(TOKYO);
    expect(tz(bare.id)).toBeUndefined();
    // And it is now the zone the jobs are known to be in.
    const here = cronIn(LONDON);
    zone.follow(PARIS);
    expect(tz(here.id)).toBe(PARIS);
  });

  it('a settings change that is not a zone change moves nothing, any number of times', () => {
    zone.follow(LONDON);
    const here = cronIn(LONDON);
    const updatedAt = here.updatedAt;
    zone.follow(LONDON);
    zone.follow(LONDON);
    expect(store.get(here.id)?.updatedAt).toBe(updatedAt);
  });

  it('keeps a job’s outside-access grant, which an ordinary edit of its schedule would drop', () => {
    zone.follow(LONDON);
    const here = cronIn(LONDON);
    store.setOutsideAccess(here.id, 'granted');
    // The control: anyone but a person changing the schedule loses the grant.
    const control = cronIn(LONDON);
    store.setOutsideAccess(control.id, 'granted');
    store.patch(control.id, {
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: TOKYO },
    });
    expect(store.get(control.id)?.outsideAccess).toBeUndefined();

    zone.follow(PARIS);

    expect(tz(here.id)).toBe(PARIS);
    expect(store.get(here.id)?.outsideAccess).toBe('granted');
    // And it is still there after a restart, when the grant is checked against the job on disk.
    const reopened = open();
    expect(reopened.get(here.id)?.outsideAccess).toBe('granted');
    expect(reopened.get(here.id)?.trigger).toMatchObject({ timezone: PARIS });
  });

  it('re-registers the schedule in the new zone', () => {
    zone.follow(LONDON);
    const here = cronIn(LONDON);
    const registered: string[] = [];
    const scheduler = new CronScheduler({
      jobs: store,
      dispatcher: undefined as never,
      logs: undefined as never,
      logger,
      registerTask: (_id, _expr, _cb, timezone) => {
        registered.push(timezone);
        return () => undefined;
      },
    });
    scheduler.start();
    expect(registered).toEqual([LONDON]);
    zone.follow(PARIS);
    expect(registered).toEqual([LONDON, PARIS]);
    expect(tz(here.id)).toBe(PARIS);
    scheduler.stop();
  });

  describe('if the server dies halfway', () => {
    it('finishes the move on the next start, moving no job twice', () => {
      zone.follow(LONDON);
      const jobs = [cronIn(LONDON), cronIn(LONDON), cronIn(LONDON)];
      store.setOutsideAccess(jobs[2]!.id, 'granted');

      // The disk gives out after the first job is across.
      const real = (store as unknown as { writeAtomic: (j: Job) => void }).writeAtomic.bind(store);
      let writes = 0;
      (store as unknown as { writeAtomic: (j: Job) => void }).writeAtomic = (j: Job): void => {
        if (++writes > 1) throw new Error('disk gone');
        real(j);
      };
      expect(() => zone.follow(PARIS)).toThrow('disk gone');
      expect(jobs.map((j) => tz(j.id)).sort()).toEqual([LONDON, LONDON, PARIS].sort());
      // The record still says London, because the move was not finished.
      expect(JSON.parse(readFileSync(join(dir, 'job-zone.json'), 'utf8'))).toEqual({
        zone: LONDON,
      });

      // The server starts again, from what is on disk.
      store = open();
      zone = new JobZone(dir, store, logger);
      const moved: Array<[string, string]> = [];
      const real2 = store.moveZone.bind(store);
      store.moveZone = (from, to): number => {
        moved.push([from, to]);
        return real2(from, to);
      };
      zone.follow(PARIS);
      expect(moved).toEqual([[LONDON, PARIS]]);
      expect(jobs.map((j) => tz(j.id))).toEqual([PARIS, PARIS, PARIS]);
      expect(store.get(jobs[2]!.id)?.outsideAccess).toBe('granted');
      expect(JSON.parse(readFileSync(join(dir, 'job-zone.json'), 'utf8'))).toEqual({ zone: PARIS });
      // And a further start moves nothing.
      moved.length = 0;
      zone.follow(PARIS);
      expect(moved).toEqual([]);
    });

    it('a server that was off when the zone changed finds out when it starts', () => {
      zone.follow(LONDON);
      const here = cronIn(LONDON);
      store = open();
      zone = new JobZone(dir, store, logger);
      zone.follow(PARIS);
      expect(tz(here.id)).toBe(PARIS);
    });
  });

  it('a record that cannot be read is said loudly and moves nothing, rather than guessing', () => {
    zone.follow(LONDON);
    const here = cronIn(LONDON);
    writeFileSync(join(dir, 'job-zone.json'), '{not json', 'utf8');
    zone.follow(PARIS);
    expect(tz(here.id)).toBe(LONDON);
    // It is rewritten, so the account's zone is known again from here on.
    expect(JSON.parse(readFileSync(join(dir, 'job-zone.json'), 'utf8'))).toEqual({ zone: PARIS });
  });
});

describe('through a running server', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-zone-e2e-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('changing the account zone in settings moves the jobs in the old zone', async () => {
    const user = generateUserKeypair();
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 's', surfaceKind: 'web', label: 's', issuedAt: 1 });
    const built = await buildAll({
      logger: false,
      registry,
      dataDir: dir,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
      gcalSubscriptions: false,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 's',
      surfaceKind: 'web',
      label: 's',
    });
    const auth = { authorization: `Bearer ${jwt}` };
    const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
      built.app.inject({ method, url, headers: auth, ...(payload ? { payload } : {}) });
    try {
      expect((await call('PATCH', '/api/settings', { timezone: LONDON })).statusCode).toBe(200);
      const mine = (
        await call('POST', '/api/jobs', {
          name: 'mine',
          trigger: { type: 'cron', expression: '0 9 * * *', timezone: LONDON },
          action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
        })
      ).json();
      const theirs = (
        await call('POST', '/api/jobs', {
          name: 'theirs',
          trigger: { type: 'cron', expression: '0 9 * * *', timezone: TOKYO },
          action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
        })
      ).json();
      expect((await call('PATCH', '/api/settings', { timezone: PARIS })).statusCode).toBe(200);
      expect((await call('GET', `/api/jobs/${mine.id}`)).json().trigger.timezone).toBe(PARIS);
      expect((await call('GET', `/api/jobs/${theirs.id}`)).json().trigger.timezone).toBe(TOKYO);
      // The scheduler holds the new zone too.
      expect(built.cronScheduler.nextRun(mine.id)).not.toBeNull();
    } finally {
      await built.app.close();
    }
  });
});
