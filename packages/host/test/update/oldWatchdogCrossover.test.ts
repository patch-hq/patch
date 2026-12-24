// Hosts of earlier builds start a watchdog and then run this build's installer. That watchdog
// has no health file to read from this build, so it must neither roll back a host that is
// starting or ready, nor roll back again a build the new host already put back. Its behaviour
// is the frozen copy in fixtures/oldUpdateWatchdog.ts.

import { mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countStart, MAX_STARTS } from '../../src/update/countStart.js';
import { flipCurrent } from '../../src/update/current.js';
import { afterSuccess } from '../../src/update/policy.js';
import { emptyRecord, readRecord, updateRecord } from '../../src/update/record.js';
import { PROBATION_BACKSTOP_MS, runWatchdog } from '../fixtures/oldUpdateWatchdog.js';

const MIN = 60_000;
let home: string;
const report = () => undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'crossover-'));
  for (const v of ['1.0.0', '1.0.1']) mkdirSync(join(home, 'versions', v), { recursive: true });
  // As this build's installer leaves it: current flipped, attempt written, no health file.
  symlinkSync(join(home, 'versions', '1.0.1'), join(home, 'current'));
  await updateRecord(home, report, () => ({
    ...emptyRecord(),
    wanted: '1.0.1',
    attempt: { id: 'a1', from: '1.0.0', to: '1.0.1', startedAt: 0, phase: 'restart', starts: 0 },
  }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** The old watchdog, on a clock that moves when it sleeps; `at` runs what the new build does at that time. */
async function watch(events: Record<number, () => void | Promise<void>>) {
  let t = 0;
  const rolled: string[] = [];
  const verdict = await runWatchdog({
    home,
    log: () => undefined,
    now: () => t,
    isAlive: () => true,
    sleep: async (ms) => {
      t += ms;
      for (const [at, run] of Object.entries(events)) if (Number(at) === t) await run();
    },
    rollBack: async (from) => {
      rolled.push(from);
      flipCurrent(home, from);
    },
  });
  return { verdict, rolled, t };
}
const current = () => readlinkSync(join(home, 'current')).split('/').pop();

describe('the old watchdog beside this build', () => {
  it('leaves a host that is still starting alone, then stops when the host settles the attempt', async () => {
    const { verdict, rolled, t } = await watch({
      [5_000]: () => void countStart(home, '1.0.1', report),
      [25 * MIN]: () => void updateRecord(home, report, (r) => afterSuccess(r, '1.0.1', 25 * MIN)),
    });
    expect(verdict).toBe('no-attempt');
    expect(rolled).toEqual([]);
    expect(t).toBe(25 * MIN);
    expect(t).toBeLessThan(PROBATION_BACKSTOP_MS);
    expect(current()).toBe('1.0.1');
  });

  it('does not roll a build back a second time when the new host already put it back', async () => {
    const { verdict, rolled } = await watch({
      [5_000]: async () => {
        for (let i = 0; i <= MAX_STARTS; i++) countStart(home, '1.0.1', report);
      },
    });
    expect(verdict).toBe('no-attempt');
    expect(rolled).toEqual([]);
    expect(current()).toBe('1.0.0');
    expect(readRecord(home, report).outcome).toMatchObject({
      result: 'rolled-back',
      code: 'probation',
    });
  });

  it('a build that never starts at all is still taken back by it after its own 30 minutes', async () => {
    const { verdict, rolled } = await watch({});
    expect(verdict).toBe('rolled-back');
    expect(rolled).toEqual(['1.0.0']);
  });
});
