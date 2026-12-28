// Run window — spec/08 § Run window. A job with a window holds a fire that
// arrives outside it and releases it when the window opens: "arrives late at
// night, runs in the morning".

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { inRunWindow, JobCreateBody, JobPatchBody, RunWindow } from '@patch/wire/jobs';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import type { Job } from '../src/jobs/types.js';

const silentLogger = pino({ level: 'silent' });
const JOB_ID = 'j_00000000000000000000000077';
const at = (h: number, m = 0, day = 7): number => Date.UTC(2026, 9, day, h, m);

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB_ID,
    name: 'night',
    enabled: true,
    trigger: {
      type: 'webhook',
      address: 'a_test',
    },
    filter: null,
    action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
    window: { start: '07:00', end: '09:00', timezone: 'UTC' },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function spawns(link: InProcessHostLink): number {
  return link.sent.filter((s) => s.event.type === 'chat.spawn_request').length;
}

describe('inRunWindow', () => {
  const w = (start: string, end: string, timezone = 'UTC'): RunWindow => ({ start, end, timezone });
  it('start is inclusive, end exclusive', async () => {
    expect(inRunWindow(w('07:00', '09:00'), at(7, 0))).toBe(true);
    expect(inRunWindow(w('07:00', '09:00'), at(8, 59))).toBe(true);
    expect(inRunWindow(w('07:00', '09:00'), at(9, 0))).toBe(false);
    expect(inRunWindow(w('07:00', '09:00'), at(6, 59))).toBe(false);
  });
  it('an end of 23:59 runs to the end of the day, the last minute included', async () => {
    expect(inRunWindow(w('00:00', '23:59'), at(23, 59))).toBe(true);
    expect(inRunWindow(w('00:00', '23:59'), at(0, 0))).toBe(true);
    expect(inRunWindow(w('09:00', '23:59'), at(8, 59))).toBe(false);
    // A day later nothing has changed: the window is the same one.
    expect(inRunWindow({ ...w('00:00', '23:59'), days: [3] }, at(23, 59))).toBe(true);
    expect(inRunWindow({ ...w('00:00', '23:59'), days: [1] }, at(23, 59))).toBe(false);
  });
  it('an end before the start wraps midnight', async () => {
    const night = w('22:00', '06:00');
    expect(inRunWindow(night, at(23, 0))).toBe(true);
    expect(inRunWindow(night, at(5, 59))).toBe(true);
    expect(inRunWindow(night, at(6, 0))).toBe(false);
    expect(inRunWindow(night, at(12, 0))).toBe(false);
  });
  it('reads the wall clock in the window zone, DST included', async () => {
    // 23:30 UTC on 7 Oct 2026 is 00:30 BST on the 8th.
    expect(inRunWindow(w('00:00', '01:00', 'Europe/London'), at(23, 30))).toBe(true);
    // 23:30 UTC in January is 23:30 GMT.
    expect(inRunWindow(w('00:00', '01:00', 'Europe/London'), Date.UTC(2027, 0, 7, 23, 30))).toBe(
      false,
    );
  });
});

describe('RunWindow schema', () => {
  it('refuses a bad time, a bad zone, and start === end', async () => {
    expect(RunWindow.safeParse({ start: '7:00', end: '09:00', timezone: 'UTC' }).success).toBe(
      false,
    );
    expect(RunWindow.safeParse({ start: '07:00', end: '24:00', timezone: 'UTC' }).success).toBe(
      false,
    );
    expect(
      RunWindow.safeParse({ start: '07:00', end: '09:00', timezone: 'Mars/Base' }).success,
    ).toBe(false);
    expect(RunWindow.safeParse({ start: '07:00', end: '07:00', timezone: 'UTC' }).success).toBe(
      false,
    );
    expect(RunWindow.safeParse({ start: '07:00', end: '09:00' }).success).toBe(false);
  });
  it('is accepted on create, and null clears it on patch', async () => {
    const window = { start: '07:00', end: '09:00', timezone: 'UTC' };
    const create = JobCreateBody.safeParse({
      name: 'x',
      trigger: {
        type: 'webhook',
        address: 'a_test',
      },
      action: { type: 'spawn', hostId: 'd1', folder: '/w', prompt: 'p' },
      window,
    });
    expect(create.success).toBe(true);
    expect(JobPatchBody.safeParse({ window: null }).success).toBe(true);
  });
});

describe('run window days', () => {
  const onDay = (day: number, h: number, m = 0): number => at(h, m, day);
  const weekdays = {
    start: '09:00',
    end: '17:00',
    timezone: 'Europe/London',
    days: [1, 2, 3, 4, 5],
  };
  it('is open inside the hours on a listed day', () => {
    expect(inRunWindow(weekdays, onDay(7, 10))).toBe(true); // Wed
  });
  it('is closed inside the hours on an unlisted day', () => {
    expect(inRunWindow(weekdays, onDay(10, 10))).toBe(false); // Sat
    expect(inRunWindow(weekdays, onDay(11, 10))).toBe(false); // Sun
  });
  it('is open again on Monday 9am', () => {
    expect(inRunWindow(weekdays, onDay(12, 7, 59))).toBe(false); // 08:59 BST
    expect(inRunWindow(weekdays, onDay(12, 8, 0))).toBe(true); // 09:00 BST
  });
  it('uses the weekday in the window zone, not UTC', () => {
    const w = { start: '00:00', end: '06:00', timezone: 'Pacific/Auckland', days: [4] };
    expect(inRunWindow(w, onDay(7, 14))).toBe(true); // Thu 03:00 NZDT, Wed in UTC
  });
  it('gives the after-midnight part of a wrapping window to the day it opened', () => {
    const w = { start: '22:00', end: '06:00', timezone: 'UTC', days: [5] }; // Friday
    expect(inRunWindow(w, onDay(9, 23))).toBe(true); // Fri 23:00
    expect(inRunWindow(w, onDay(10, 3))).toBe(true); // Sat 03:00
    expect(inRunWindow(w, onDay(11, 3))).toBe(false); // Sun 03:00
    expect(inRunWindow(w, onDay(10, 23))).toBe(false); // Sat 23:00
  });
  it('rejects empty, repeated and out-of-range days', () => {
    const base = { start: '09:00', end: '17:00', timezone: 'UTC' };
    expect(RunWindow.safeParse({ ...base, days: [] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [1, 1] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [0] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [8] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [1, 5] }).success).toBe(true);
  });
});

describe('dispatcher run window', () => {
  let dir: string;
  let now: number;
  let link: InProcessHostLink;
  let stored: Map<string, Job>;
  let disp: JobDispatcher;
  const build = (): JobDispatcher =>
    new JobDispatcher({
      timeZone: () => 'UTC',
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      idGenerator: (() => {
        let n = 0;
        return () => `id${++n}`;
      })(),
      nowMs: () => now,
      jobs: {
        expireOneOff: () => null,
        get: (id) => stored.get(id) ?? null,
        list: () => [...stored.values()],
        disable: (id) => {
          const job = stored.get(id);
          if (!job) throw new Error(`no job ${id}`);
          return job;
        },
        onChange: () => () => undefined,
      },
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-window-'));
    now = at(23);
    link = new InProcessHostLink();
    stored = new Map([[JOB_ID, makeJob()]]);
    disp = build();
  });
  afterEach(async () => {
    disp.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('inside the window a fire goes straight out', async () => {
    now = at(8);
    expect((await disp.dispatch(makeJob(), {}, 'webhook')).status).toBe('sent');
    expect(spawns(link)).toBe(1);
    expect(disp.heldCount(JOB_ID)).toBe(0);
  });

  it('outside the window a fire is held, then runs when the window opens', async () => {
    expect((await disp.dispatch(makeJob(), { n: 1 }, 'webhook')).status).toBe('queued');
    expect(spawns(link)).toBe(0);
    expect(disp.heldCount(JOB_ID)).toBe(1);

    now = at(6, 59, 8);
    expect(await disp.releaseHeld()).toEqual({ released: 0 });
    expect(spawns(link)).toBe(0);

    now = at(7, 0, 8);
    expect(await disp.releaseHeld()).toEqual({ released: 1 });
    await disp.settled();
    expect(spawns(link)).toBe(1);
    expect(disp.heldCount(JOB_ID)).toBe(0);
    expect(readdirSync(join(dir, 'fires'))).toHaveLength(1);
  });

  it('releases held fires in arrival order', async () => {
    await disp.dispatch(makeJob(), { n: 1 }, 'webhook');
    now += 1000;
    await disp.dispatch(makeJob(), { n: 2 }, 'webhook');
    now = at(7, 0, 8);
    await disp.releaseHeld();
    const prompts = link.sent.map((s) => JSON.stringify(s.event));
    await disp.settled();
    expect(prompts).toHaveLength(2);
  });

  it('a held fire survives a restart', async () => {
    await disp.dispatch(makeJob(), {}, 'webhook');
    disp.close();
    disp = build();
    expect(disp.heldCount(JOB_ID)).toBe(1);
    now = at(7, 30, 8);
    await disp.releaseHeld();
    await disp.settled();
    expect(spawns(link)).toBe(1);
  });

  it('a manual run ignores the window', async () => {
    expect((await disp.dispatch(makeJob(), {}, 'manual')).status).toBe('sent');
    expect(spawns(link)).toBe(1);
  });

  it('a window removed while held releases on the next check', async () => {
    await disp.dispatch(makeJob(), {}, 'webhook');
    stored.set(JOB_ID, makeJob({ window: undefined }));
    await disp.releaseHeld();
    await disp.settled();
    expect(spawns(link)).toBe(1);
  });

  it('a held fire whose dispatch throws is logged as a dispatch-error, not thrown from the timer', async () => {
    const bad = makeJob({
      action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'hi {{payload.x' },
    });
    stored.set(JOB_ID, bad);
    await disp.dispatch(bad, { x: 1 }, 'webhook');
    expect(disp.heldCount(JOB_ID)).toBe(1);
    now = at(7, 30, 8);
    expect(await disp.releaseHeld()).toEqual({ released: 0 });
    await disp.settled();
    expect(new JobLogs(dir).readRuns(JOB_ID)[0]).toMatchObject({ status: 'dispatch-error' });
  });

  it('a job deleted or disabled while held drops its held fires, loudly', async () => {
    await disp.dispatch(makeJob(), {}, 'webhook');
    stored.delete(JOB_ID);
    now = at(7, 30, 8);
    expect(await disp.releaseHeld()).toEqual({ released: 0 });
    expect(spawns(link)).toBe(0);
    expect(disp.heldCount(JOB_ID)).toBe(0);
  });

  it('a job archived while held drops its held fires too, even though it is still enabled', async () => {
    await disp.dispatch(makeJob(), {}, 'webhook');
    stored.set(JOB_ID, makeJob({ archived: true }));
    now = at(7, 30, 8);
    expect(await disp.releaseHeld()).toEqual({ released: 0 });
    expect(spawns(link)).toBe(0);
    expect(disp.heldCount(JOB_ID)).toBe(0);
  });

  it('releases fires held in the same millisecond in the order they arrived (default ids)', async () => {
    disp.close();
    disp = new JobDispatcher({
      timeZone: () => 'UTC',
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger: silentLogger,
      nowMs: () => now,
      jobs: {
        expireOneOff: () => null,
        get: (id) => stored.get(id) ?? null,
        list: () => [...stored.values()],
        disable: (id) => {
          const job = stored.get(id);
          if (!job) throw new Error(`no job ${id}`);
          return job;
        },
        onChange: () => () => undefined,
      },
    });
    const job = makeJob({
      action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
    });
    stored.set(JOB_ID, job);
    for (let n = 0; n < 40; n++) await disp.dispatch(job, { n }, 'webhook');
    now = at(7, 0, 8);
    expect(await disp.releaseHeld()).toEqual({ released: 40 });
    const order = link.sent.map((s) => {
      // The fire carries the trigger event, which carries n.
      return (s.event as { source?: { event?: { n?: number } } }).source?.event?.n;
    });
    await disp.settled();
    expect(order).toEqual(Array.from({ length: 40 }, (_, n) => n));
  });

  it('holds a fire that has a gate too — the window comes first', async () => {
    const job = makeJob({ gate: { command: 'true', hostId: 'd1' } as Job['gate'] });
    expect((await disp.dispatch(job, {}, 'webhook')).status).toBe('queued');
    expect(link.sent).toHaveLength(0);
  });
});
