// What a host does with the record when it starts. A kill at any point of an update leaves the
// record naming an attempt and the disk wherever the kill found it; this is the one recovery.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flipCurrent } from '../../src/update/current.js';
import { reconcile, updateWorkRoot } from '../../src/update/reconcile.js';
import {
  emptyRecord,
  readRecord,
  updateRecord,
  type UpdateRecord,
} from '../../src/update/record.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'reconcile-'));
  for (const v of ['1.0.0', '1.0.1']) mkdirSync(join(home, 'versions', v), { recursive: true });
  symlinkSync(join(home, 'versions', '1.0.0'), join(home, 'current'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const report = () => undefined;
const attempt = (
  phase: 'download' | 'activate' | 'restart',
  installerPid?: number,
): UpdateRecord => ({
  ...emptyRecord(),
  wanted: '1.0.1',
  attempt: {
    id: 'a1',
    from: '1.0.0',
    to: '1.0.1',
    startedAt: 1,
    phase,
    ...(installerPid ? { installerPid } : {}),
  },
});
const seed = (rec: UpdateRecord) => updateRecord(home, report, () => rec);
const current = () => readlinkSync(join(home, 'current')).split('/').pop();
const deadPid = 2 ** 22 + 12345;

describe('a host that starts with an attempt in the record', () => {
  it('goes on with the build it is, whatever the record says it came from', async () => {
    mkdirSync(join(home, 'versions', 'planted'));
    const { attempt: made, ...rest } = attempt('activate', deadPid);
    await seed({ ...rest, attempt: { ...made!, from: 'planted' } });
    await reconcile({ patchHome: home, version: '1.0.0', report, now: () => 5000 });
    expect(current()).toBe('1.0.0');
  });

  it.each(['download', 'activate', 'restart'] as const)(
    'killed during %s with no installer left: the attempt is recorded as interrupted and retried',
    async (phase) => {
      await seed(attempt(phase, deadPid));
      const rec = await reconcile({ patchHome: home, version: '1.0.0', report, now: () => 5000 });
      expect(rec.attempt).toBeUndefined();
      expect(rec.outcome).toMatchObject({
        result: 'failed',
        kind: 'transient',
        code: 'interrupted',
      });
      expect(rec.outcome?.message).toContain(phase);
      expect(rec.nextRetryAt).toBeGreaterThan(5000);
      expect(current()).toBe('1.0.0');
    },
  );

  it('killed after the flip and before the restart: `current` is put back', async () => {
    flipCurrent(home, '1.0.1');
    await seed(attempt('restart', deadPid));
    await reconcile({ patchHome: home, version: '1.0.0', report });
    expect(current()).toBe('1.0.0');
  });

  it('an installer still running is left to finish', async () => {
    await seed(attempt('activate', process.pid));
    const rec = await reconcile({ patchHome: home, version: '1.0.0', report });
    expect(rec.attempt).toMatchObject({ id: 'a1', phase: 'activate' });
    expect(rec.outcome).toBeUndefined();
  });

  it('the new host, started by the restart, leaves the attempt for its own ready to settle', async () => {
    flipCurrent(home, '1.0.1');
    await seed(attempt('restart', deadPid));
    const rec = await reconcile({ patchHome: home, version: '1.0.1', report });
    expect(rec.attempt).toMatchObject({ id: 'a1', phase: 'restart' });
    expect(current()).toBe('1.0.1');
  });

  it('an attempt that names neither this version is stale', async () => {
    await seed(attempt('activate', deadPid));
    const rec = await reconcile({ patchHome: home, version: '0.9.0', report });
    expect(rec.attempt).toBeUndefined();
    expect(rec.outcome?.code).toBe('interrupted');
  });
});

describe('a host that starts on the version it wanted', () => {
  it('forgets the wish, the stuck clock and the retry', async () => {
    await seed({ ...emptyRecord(), wanted: '1.0.1', since: 5, nextRetryAt: 9, attempts: 2 });
    const rec = await reconcile({ patchHome: home, version: '1.0.1', report });
    expect(rec).toEqual({ v: 1, attempts: 0 });
  });
  it('keeps a wish for something newer', async () => {
    await seed({ ...emptyRecord(), wanted: '1.0.2', attempts: 2 });
    const rec = await reconcile({ patchHome: home, version: '1.0.1', report });
    expect(rec.wanted).toBe('1.0.2');
  });
});

describe('leftover unpacked builds', () => {
  const leave = () => {
    mkdirSync(join(updateWorkRoot(home), 'old', 'build'), { recursive: true });
    writeFileSync(join(updateWorkRoot(home), 'old', 'build', 'install'), '');
  };
  it('are removed when no installer is running', async () => {
    leave();
    await reconcile({ patchHome: home, version: '1.0.0', report });
    expect(existsSync(join(updateWorkRoot(home), 'old'))).toBe(false);
  });
  it('are kept while an installer runs from one', async () => {
    leave();
    await seed(attempt('activate', process.pid));
    await reconcile({ patchHome: home, version: '1.0.0', report });
    expect(existsSync(join(updateWorkRoot(home), 'old'))).toBe(true);
  });
});

it('a missing or damaged record is no history, not an error', async () => {
  writeFileSync(join(home, 'update.json'), 'garbage');
  const rec = await reconcile({ patchHome: home, version: '1.0.0', report });
  expect(rec).toEqual({ v: 1, attempts: 0 });
  expect(readRecord(home, report)).toEqual({ v: 1, attempts: 0 });
});
