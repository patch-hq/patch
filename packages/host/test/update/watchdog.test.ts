import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyRecord, readRecord, updateRecord } from '../../src/update/record.js';
import { onProbation, recordAlive, runWatchdog } from '../../src/update/watchdog.js';

let home: string;
const report = () => undefined;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'watchdog-'));
  await updateRecord(home, report, () => ({
    ...emptyRecord(),
    wanted: '1.0.1',
    attempt: { id: 'a1', from: '1.0.0', to: '1.0.1', startedAt: 0, phase: 'probation' },
  }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function clock(tick?: (t: number) => void) {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      tick?.(t);
    },
  };
}
const deps = (over: Partial<Parameters<typeof runWatchdog>[0]> = {}) => ({
  home,
  log: () => undefined,
  rollBack: async () => {
    throw new Error('must not roll back');
  },
  ...over,
});

describe('the update watchdog', () => {
  it('commits once the new host has stayed connected for the stable period', async () => {
    const verdict = await runWatchdog(
      deps({ ...clock((t) => t >= 10_000 && recordAlive(home, '1.0.1', t)) }),
    );
    expect(verdict).toBe('committed');
    const rec = readRecord(home, report);
    expect(rec.attempt).toBeUndefined();
    expect(rec.wanted).toBeUndefined();
    expect(rec.outcome).toMatchObject({ result: 'succeeded', version: '1.0.1' });
    expect(rec.attempts).toBe(0);
  });

  it('rolls back a host that never connects, and says so in the record', async () => {
    const rolled: string[] = [];
    const verdict = await runWatchdog(
      deps({ ...clock(), rollBack: async (from) => void rolled.push(from) }),
    );
    expect(verdict).toBe('rolled-back');
    expect(rolled).toEqual(['1.0.0']);
    const rec = readRecord(home, report);
    expect(rec.attempt).toBeUndefined();
    expect(rec.outcome).toMatchObject({
      result: 'rolled-back',
      code: 'probation',
      kind: 'transient',
    });
    expect(rec.outcome?.message).toContain('never connected');
    expect(rec.nextRetryAt).toBeGreaterThan(0);
  });

  it('leaves the note an older build reads, so it does not retry the bad version', async () => {
    await runWatchdog(deps({ ...clock(), rollBack: async () => {} }));
    expect(JSON.parse(readFileSync(join(home, 'host.json'), 'utf8')).lastAutoUpdateAttempt).toBe(
      '1.0.1',
    );
  });

  it('rolls back a host that connected but went silent', async () => {
    recordAlive(home, '1.0.1', 0);
    const verdict = await runWatchdog(deps({ ...clock(), rollBack: async () => {} }));
    expect(verdict).toBe('rolled-back');
    expect(readRecord(home, report).outcome?.message).toContain('went silent');
  });

  it('a host that connected but never held the line long enough is rolled back', async () => {
    const verdict = await runWatchdog(
      deps({
        ...clock((t) => recordAlive(home, '1.0.1', t - (t % 20_000 === 0 ? 0 : 0))),
        stableMs: 10 * 60_000,
        rollBack: async () => {},
      }),
    );
    expect(verdict).toBe('rolled-back');
    expect(readRecord(home, report).outcome?.message).toContain('did not stay up long enough');
  });

  it('says when the rollback itself failed', async () => {
    await runWatchdog(
      deps({
        ...clock(),
        rollBack: async () => {
          throw new Error('launchctl said no');
        },
      }),
    );
    expect(readRecord(home, report).outcome?.message).toContain(
      'ROLLBACK FAILED: launchctl said no',
    );
    expect(existsSync(join(home, 'host.json'))).toBe(false);
  });

  it('stands down when the attempt ended some other way', async () => {
    await updateRecord(home, report, ({ attempt: _a, ...r }) => r);
    expect(await runWatchdog(deps(clock()))).toBe('no-attempt');
  });

  it('stands down when a newer attempt took over', async () => {
    const c = clock((t) => {
      if (t === 5_000) {
        void updateRecord(home, report, (r) => ({ ...r, attempt: { ...r.attempt!, id: 'a2' } }));
      }
    });
    expect(
      await runWatchdog(
        deps({
          ...c,
          sleep: async (ms) => {
            await c.sleep(ms);
            await new Promise((r) => setTimeout(r, 50));
          },
        }),
      ),
    ).toBe('superseded');
  });
});

describe('who is on probation', () => {
  it('the version an attempt names, and no other', () => {
    expect(onProbation(home, '1.0.1', report)).toBe(true);
    expect(onProbation(home, '1.0.0', report)).toBe(false);
  });
  it('the version an older host put on probation, so its watchdog is fed too', async () => {
    await updateRecord(home, report, ({ attempt: _a, ...r }) => r);
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, 'update-probation.json'),
      JSON.stringify({ from: '1.0.0', to: '1.0.1' }),
    );
    expect(onProbation(home, '1.0.1', report)).toBe(true);
  });
  it('an unbroken connection reads as one long stretch', () => {
    recordAlive(home, '1.0.1', 100);
    recordAlive(home, '1.0.1', 40_000);
    const alive = JSON.parse(readFileSync(join(home, 'update-probation.alive.json'), 'utf8'));
    expect(alive).toMatchObject({ since: 100, at: 40_000, version: '1.0.1' });
  });
});
