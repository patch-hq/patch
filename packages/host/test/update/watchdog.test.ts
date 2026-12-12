import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flipCurrent } from '../../src/update/current.js';
import { markAttemptedForOlderBuilds, recordAlive } from '../../src/update/legacyProbation.js';
import { onProbation, readHealth, recordReady, recordStart } from '../../src/update/probation.js';
import { emptyRecord, readRecord, updateRecord } from '../../src/update/record.js';
import {
  PROBATION_BACKSTOP_MS,
  PROBATION_READY_MS,
  runWatchdog,
} from '../../src/update/watchdog.js';

const MIN = 60_000;
let home: string;
const report = () => undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'watchdog-'));
  for (const v of ['1.0.0', '1.0.1', '0.9.0']) {
    mkdirSync(join(home, 'versions', v), { recursive: true });
  }
  symlinkSync(join(home, 'versions', '1.0.1'), join(home, 'current'));
  await updateRecord(home, report, () => ({
    ...emptyRecord(),
    wanted: '1.0.1',
    attempt: { id: 'a1', from: '1.0.0', to: '1.0.1', startedAt: 0, phase: 'probation' },
  }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** The new host's processes: `alive` says which are running. The clock moves when the watchdog sleeps. */
function world(alive: Set<number>, onTime?: (t: number) => void) {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      onTime?.(t);
    },
    isAlive: (pid: number) => alive.has(pid),
  };
}
const writeHealth = (starts: number[], ready?: { pid: number; at: number }) =>
  writeFileSync(
    join(home, 'update-probation.health.json'),
    JSON.stringify({ attempt: 'a1', starts, ...(ready ? { ready } : {}) }),
  );

/** A rollback that does what the real one does: points `current` back. */
const deps = (w: ReturnType<typeof world>, rolled: string[] = []) => ({
  home,
  log: () => undefined,
  ...w,
  rollBack: async (from: string) => {
    rolled.push(from);
    flipCurrent(home, from);
  },
});
const mustNotRollBack = {
  rollBack: async () => {
    throw new Error('must not roll back');
  },
};
const versions = () => readdirSync(join(home, 'versions')).sort();

describe('a healthy update', () => {
  it('is committed once the ready process has stayed alive, then old versions are pruned', async () => {
    const w = world(new Set([10]), (t) => t === 10_000 && writeHealth([10], { pid: 10, at: t }));
    writeHealth([10]);
    const verdict = await runWatchdog({ ...deps(w), ...mustNotRollBack });
    expect(verdict).toBe('committed');
    const rec = readRecord(home, report);
    expect(rec.attempt).toBeUndefined();
    expect(rec.wanted).toBeUndefined();
    expect(rec.outcome).toMatchObject({ result: 'succeeded', version: '1.0.1' });
    expect(versions()).toEqual(['1.0.1']);
  });

  it('is committed after an 8 minute boot with the server unreachable throughout', async () => {
    const w = world(new Set([10]), (t) => t === 8 * MIN && writeHealth([10], { pid: 10, at: t }));
    writeHealth([10]);
    const verdict = await runWatchdog({ ...deps(w), ...mustNotRollBack });
    expect(verdict).toBe('committed');
    expect(readRecord(home, report).outcome?.result).toBe('succeeded');
  });

  it('keeps waiting while a started process is alive and not ready', async () => {
    const w = world(new Set([10]), (t) => {
      if (t > 3 * PROBATION_BACKSTOP_MS) throw new Error('still waiting');
    });
    writeHealth([10]);
    const rolled: string[] = [];
    await expect(runWatchdog(deps(w, rolled))).rejects.toThrow('still waiting');
    expect(rolled).toEqual([]);
  });

  it('does not commit a ready process before it has stayed up long enough', async () => {
    const w = world(new Set([10]), (t) => t === 5_000 && writeHealth([10], { pid: 10, at: t }));
    writeHealth([10]);
    await runWatchdog({ ...deps(w), ...mustNotRollBack });
    expect(w.now()).toBeGreaterThanOrEqual(5_000 + PROBATION_READY_MS);
  });
});

describe('an unhealthy update', () => {
  it('rolls back a crash loop: three processes died at start and none became ready', async () => {
    writeHealth([10, 11, 12]);
    const rolled: string[] = [];
    const verdict = await runWatchdog(deps(world(new Set()), rolled));
    expect(verdict).toBe('rolled-back');
    expect(rolled).toEqual(['1.0.0']);
    const rec = readRecord(home, report);
    expect(rec.attempt).toBeUndefined();
    expect(rec.outcome).toMatchObject({
      result: 'rolled-back',
      code: 'probation',
      kind: 'permanent',
    });
    expect(rec.outcome?.message).toContain('died 3 times');
  });

  it('rolls back with the old version still on disk, and keeps it there', async () => {
    writeHealth([10, 11, 12]);
    await runWatchdog(deps(world(new Set())));
    expect(readlinkSync(join(home, 'current'))).toBe(join(home, 'versions', '1.0.0'));
    expect(versions()).toContain('1.0.0');
  });

  it('leaves the note an older build reads, so it does not retry the bad version', async () => {
    writeHealth([10, 11, 12]);
    await runWatchdog(deps(world(new Set())));
    expect(JSON.parse(readFileSync(join(home, 'host.json'), 'utf8')).lastAutoUpdateAttempt).toBe(
      '1.0.1',
    );
  });

  it('two dead starts are not a crash loop: only the backstop rolls back', async () => {
    writeHealth([10, 11]);
    const w = world(new Set());
    await runWatchdog({ ...deps(w), rollBack: async () => undefined });
    expect(w.now()).toBeGreaterThanOrEqual(PROBATION_BACKSTOP_MS);
  });

  it('rolls back when no start was ever recorded, after the backstop', async () => {
    const w = world(new Set());
    const verdict = await runWatchdog({ ...deps(w), rollBack: async () => undefined });
    expect(verdict).toBe('rolled-back');
    expect(w.now()).toBeGreaterThanOrEqual(PROBATION_BACKSTOP_MS);
    expect(readRecord(home, report).outcome?.message).toContain('no running process');
  });

  it('says when the rollback itself failed', async () => {
    writeHealth([10, 11, 12]);
    await runWatchdog({
      ...deps(world(new Set())),
      rollBack: async () => {
        throw new Error('launchctl said no');
      },
    });
    expect(readRecord(home, report).outcome?.message).toContain(
      'ROLLBACK FAILED: launchctl said no',
    );
    expect(existsSync(join(home, 'host.json'))).toBe(false);
  });
});

describe('who the watchdog answers to', () => {
  it('stands down when the attempt ended some other way', async () => {
    await updateRecord(home, report, ({ attempt: _a, ...r }) => r);
    expect(await runWatchdog({ ...deps(world(new Set())), ...mustNotRollBack })).toBe('no-attempt');
  });

  it('stands down when a newer attempt took over', async () => {
    const w = world(new Set(), (t) => {
      if (t === 5_000) {
        void updateRecord(home, report, (r) => ({ ...r, attempt: { ...r.attempt!, id: 'a2' } }));
      }
    });
    expect(
      await runWatchdog({
        ...deps(w),
        ...mustNotRollBack,
        sleep: async (ms) => {
          await w.sleep(ms);
          await new Promise((r) => setTimeout(r, 50));
        },
      }),
    ).toBe('superseded');
  });

  it('ignores facts left by an earlier attempt', () => {
    writeFileSync(
      join(home, 'update-probation.health.json'),
      JSON.stringify({ attempt: 'old', starts: [1, 2, 3] }),
    );
    expect(readHealth(home, 'a1', report).starts).toEqual([]);
  });

  it('reads a damaged facts file as empty, and says so', () => {
    writeFileSync(join(home, 'update-probation.health.json'), '{nope');
    const said: string[] = [];
    expect(readHealth(home, 'a1', (m) => said.push(m)).starts).toEqual([]);
    expect(said[0]).toContain('unreadable');
  });
});

describe('what the new host writes down', () => {
  it('records each start, then the ready process, only for the version on probation', () => {
    recordStart(home, '1.0.1', report);
    recordStart(home, '9.9.9', report);
    recordReady(home, '1.0.1', report);
    const health = readHealth(home, 'a1', report);
    expect(health.starts).toEqual([process.pid]);
    expect(health.ready?.pid).toBe(process.pid);
  });

  it('writes nothing when no update is on probation', async () => {
    await updateRecord(home, report, ({ attempt: _a, ...r }) => r);
    recordStart(home, '1.0.1', report);
    expect(existsSync(join(home, 'update-probation.health.json'))).toBe(false);
  });
});

describe('for the previous build’s watchdog', () => {
  it('on probation is the attempt, or what an older host left', async () => {
    expect(onProbation(home, '1.0.1', report)).toBe(true);
    expect(onProbation(home, '1.0.0', report)).toBe(false);
    await updateRecord(home, report, ({ attempt: _a, ...r }) => r);
    writeFileSync(
      join(home, 'update-probation.json'),
      JSON.stringify({ from: '1.0.0', to: '1.0.1' }),
    );
    expect(onProbation(home, '1.0.1', report)).toBe(true);
  });

  it('the heartbeat keeps its shape: an unbroken connection reads as one long stretch', () => {
    recordAlive(home, '1.0.1', 100);
    recordAlive(home, '1.0.1', 40_000);
    const alive = JSON.parse(readFileSync(join(home, 'update-probation.alive.json'), 'utf8'));
    expect(alive).toMatchObject({ since: 100, at: 40_000, version: '1.0.1', pid: process.pid });
  });

  it('leaves the retry note', () => {
    markAttemptedForOlderBuilds(home, '1.0.1');
    expect(JSON.parse(readFileSync(join(home, 'host.json'), 'utf8')).lastAutoUpdateAttempt).toBe(
      '1.0.1',
    );
  });
});
