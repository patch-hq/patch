import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BACKUP_SETTINGS } from '@patch/wire';
import { Database } from '../../src/db/database.js';
import { listSnapshots } from '../../src/backup/manifest.js';
import { restoreSnapshot } from '../../src/backup/restore.js';
import { pruneSnapshots } from '../../src/backup/retention.js';
import { BackupService } from '../../src/backup/service.js';
import { takeSnapshot, type SnapshotTarget } from '../../src/backup/snapshot.js';
import { readState } from '../../src/backup/state.js';
import { FIXTURE_MODULE, fixture } from '../db/fixture.js';
import { useTempDir } from '../db/helpers.js';

const dir = useTempDir();
const open: Database[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.close()));
});

const quiet = { info: () => undefined, error: () => undefined };
const at = (n: number) => new Date(Date.UTC(2026, 11, 17, n));
const msg = (seq: number) => ({ chatId: 'c', seq, body: { n: seq } });

function layout(): { target: SnapshotTarget; data: string } {
  const data = join(dir.path, 'data');
  mkdirSync(join(data, 'chat-logs', 'blobs'), { recursive: true });
  return {
    data,
    target: {
      root: join(dir.path, 'backup'),
      dataDir: data,
      databasePath: 'patch.db',
      blobsPath: 'chat-logs/blobs',
    },
  };
}

function addBlob(data: string, sha: string, content: string): void {
  const shard = join(data, 'chat-logs', 'blobs', sha.slice(0, 2));
  mkdirSync(shard, { recursive: true });
  writeFileSync(join(shard, sha.slice(2)), content);
}

async function openAt(data: string): Promise<Database> {
  const db = await Database.open({
    path: join(data, 'patch.db'),
    modules: [FIXTURE_MODULE],
    onFatal: () => undefined,
  });
  open.push(db);
  return db;
}

describe('snapshot', () => {
  it('copies the database, names it in a manifest and copies only blobs it lacks', async () => {
    const { data, target } = layout();
    const db = await openAt(data);
    await db.write(fixture.append, [msg(0), msg(1)]);
    addBlob(data, 'aa11', 'first');
    const one = await takeSnapshot(target, at(1));
    expect(one.blobs.count).toBe(1);
    expect(one.database.path).toBe('patch.db');

    addBlob(data, 'bb22', 'second');
    const kept = join(target.root, 'blobs', 'aa', '11');
    writeFileSync(kept, 'marker');
    const two = await takeSnapshot(target, at(2));
    expect(two.blobs.count).toBe(2);
    expect(readFileSync(kept, 'utf8')).toBe('marker');
    expect(listSnapshots(join(target.root, 'snapshots')).map((m) => m.id)).toEqual([
      one.id,
      two.id,
    ]);
  });

  it('keeps accepting writes while the copy runs, and the copy is whole', async () => {
    const { data, target } = layout();
    const db = await openAt(data);
    await db.write(
      fixture.append,
      Array.from({ length: 2000 }, (_, i) => msg(i)),
    );
    const snapshot = takeSnapshot(target, at(1));
    for (let i = 2000; i < 2100; i++) await db.write(fixture.append, [msg(i)]);
    const manifest = await snapshot;
    expect(manifest.database.bytes).toBeGreaterThan(0);
    const dest = join(dir.path, 'restored');
    restoreSnapshot(target.root, dest);
    const copy = await openAt(dest);
    const page = JSON.parse(
      await copy.read(fixture.page, { chatId: 'c', before: 99999, limit: 3000 }),
    );
    expect(page.length).toBeGreaterThanOrEqual(2000);
  });

  it('rejects a database that is not intact and leaves no snapshot behind', async () => {
    const { data, target } = layout();
    writeFileSync(join(data, 'patch.db'), 'not a database'.repeat(500));
    await expect(takeSnapshot(target, at(1))).rejects.toThrow();
    expect(readdirSync(join(target.root, 'snapshots'))).toEqual([]);
  });
});

describe('scale', () => {
  it('does not stall writes while a larger database is copied', async () => {
    const { data, target } = layout();
    const db = await openAt(data);
    const body = 'x'.repeat(1000);
    for (let start = 0; start < 40000; start += 2000) {
      await db.write(
        fixture.append,
        Array.from({ length: 2000 }, (_, i) => ({ chatId: 'c', seq: start + i, body })),
      );
    }
    let done = false;
    const snapshot = takeSnapshot(target, at(1)).finally(() => (done = true));
    let worst = 0;
    let during = 0;
    for (let seq = 40000; !done; seq++) {
      const began = performance.now();
      await db.write(fixture.append, [{ chatId: 'c', seq, body }]);
      worst = Math.max(worst, performance.now() - began);
      during++;
    }
    await snapshot;
    expect(during).toBeGreaterThan(5);
    expect(worst).toBeLessThan(500);
  }, 60_000);
});

describe('retention', () => {
  it('removes the oldest snapshots past keep, and never a blob', async () => {
    const { data, target } = layout();
    await openAt(data);
    addBlob(data, 'aa11', 'blob');
    for (let h = 1; h <= 4; h++) await takeSnapshot(target, at(h));
    const snapshots = join(target.root, 'snapshots');
    mkdirSync(join(snapshots, '.tmp-dead'));
    const removed = pruneSnapshots(snapshots, 2);
    expect(removed).toHaveLength(2);
    expect(readdirSync(snapshots)).toHaveLength(2);
    expect(readdirSync(join(target.root, 'blobs', 'aa'))).toEqual(['11']);
  });
});

describe('restore', () => {
  it('rebuilds the data folder and boots a database on it', async () => {
    const { data, target } = layout();
    const db = await openAt(data);
    await db.write(fixture.append, [msg(0), msg(1), msg(2)]);
    addBlob(data, 'aa11', 'blob');
    await takeSnapshot(target, at(1));
    const dest = join(dir.path, 'restored');
    restoreSnapshot(target.root, dest);
    expect(readFileSync(join(dest, 'chat-logs', 'blobs', 'aa', '11'), 'utf8')).toBe('blob');
    const copy = await openAt(dest);
    const page = JSON.parse(await copy.read(fixture.page, { chatId: 'c', before: 9, limit: 10 }));
    expect(page.map((e: { seq: number }) => e.seq)).toEqual([2, 1, 0]);
  });

  it('refuses a folder that is not empty and a snapshot that no longer matches its manifest', async () => {
    const { data, target } = layout();
    await openAt(data);
    const manifest = await takeSnapshot(target, at(1));
    const full = join(dir.path, 'full');
    mkdirSync(full);
    writeFileSync(join(full, 'x'), '');
    expect(() => restoreSnapshot(target.root, full)).toThrow('not empty');
    writeFileSync(join(target.root, 'snapshots', manifest.id, 'patch.db'), 'changed');
    expect(() => restoreSnapshot(target.root, join(dir.path, 'new'))).toThrow('does not match');
  });
});

describe('service', () => {
  function service(data: string, notify = vi.fn(async () => undefined)) {
    const stateFile = join(dir.path, 'backup-state.json');
    const svc = new BackupService({
      settings: () => ({ ...DEFAULT_BACKUP_SETTINGS, directory: join(dir.path, 'backup') }),
      dataDir: data,
      databasePath: 'patch.db',
      blobsPath: 'chat-logs/blobs',
      stateFile,
      log: quiet,
      notify,
    });
    return { svc, notify, stateFile };
  }

  it('records a success', async () => {
    const { data } = layout();
    await openAt(data);
    const { svc, stateFile, notify } = service(data);
    await svc.run();
    expect(readState(stateFile, quiet).lastSuccessAt).toBeTruthy();
    expect(notify).not.toHaveBeenCalled();
  });

  it('records a failure, tells the user and rethrows', async () => {
    const { data } = layout();
    const { svc, stateFile, notify } = service(data);
    await expect(svc.run()).rejects.toThrow('ENOENT');
    expect(readState(stateFile, quiet).lastFailure?.message).toContain('ENOENT');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'backup' }));
  });

  describe('schedule', () => {
    const everyMs = DEFAULT_BACKUP_SETTINGS.everyHours * 3_600_000;
    const started = (data: string, clock: { t: number }) => {
      const made = service(data);
      const svc = new BackupService({
        settings: () => ({ ...DEFAULT_BACKUP_SETTINGS, directory: join(dir.path, 'backup') }),
        dataDir: data,
        databasePath: 'patch.db',
        blobsPath: 'chat-logs/blobs',
        stateFile: made.stateFile,
        log: quiet,
        notify: made.notify,
        now: () => new Date(clock.t),
      });
      svc.start();
      return { svc, stateFile: made.stateFile };
    };

    it('does not snapshot a new account at boot, and records when the schedule began', async () => {
      const { data } = layout();
      await openAt(data);
      const clock = { t: Date.UTC(2026, 0, 1) };
      const { svc, stateFile } = started(data, clock);
      await svc.stop();
      const state = readState(stateFile, quiet);
      expect(state.lastSuccessAt).toBeUndefined();
      expect(state.firstSeenAt).toBe(new Date(clock.t).toISOString());
    });

    it('snapshots once an interval has passed since the schedule began', async () => {
      const { data } = layout();
      await openAt(data);
      const clock = { t: Date.UTC(2026, 0, 1) };
      await started(data, clock).svc.stop();
      clock.t += everyMs;
      const { svc, stateFile } = started(data, clock);
      await svc.stop();
      expect(readState(stateFile, quiet).lastSuccessAt).toBeTruthy();
    });
  });
});
