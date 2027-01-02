// The coordinator over real worker threads.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Database, exitOnFatal } from '../../src/db/database.js';
import { FIXTURE_MODULE, fixture } from './fixture.js';
import { migratedDb, NEWER_VERSION, useTempDir } from './helpers.js';
import { openReader } from '../../src/db/sqlite.js';

const dir = useTempDir();
const open: Database[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.close()));
});

async function openDb(over: Partial<Parameters<typeof Database.open>[0]> = {}) {
  const db = await Database.open({
    path: dir.file(),
    modules: [FIXTURE_MODULE],
    onFatal: () => undefined,
    ...over,
  });
  open.push(db);
  return db;
}
const msg = (seq: number) => ({ chatId: 'c', seq, body: {} });

describe('Database', () => {
  it('shares one commit between writes that queue while a batch is in flight', async () => {
    const sizes: number[] = [];
    const db = await openDb({ onBatch: (n) => sizes.push(n) });
    await Promise.all(Array.from({ length: 50 }, (_, i) => db.write(fixture.append, [msg(i)])));
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(50);
    expect(sizes.length).toBeLessThan(50);
    expect(Math.max(...sizes)).toBeGreaterThan(1);
  });

  it('resolves a write only once it is committed and visible to other connections', async () => {
    const db = await openDb();
    const other = openReader(dir.file());
    const count = () => other.prepare('SELECT count(*) AS n FROM events').get();
    expect(count()).toEqual({ n: 0 });
    await db.write(fixture.append, [msg(0)]);
    expect(count()).toEqual({ n: 1 });
  });

  it('rejects only the write that failed, loudly, with its message', async () => {
    const db = await openDb();
    const [bad, good] = await Promise.allSettled([
      db.write(fixture.fail, { message: 'boom' }),
      db.write(fixture.append, [msg(0)]),
    ]);
    expect(bad).toMatchObject({ status: 'rejected', reason: { message: 'boom' } });
    expect(good).toMatchObject({ status: 'fulfilled', value: 1 });
  });

  it('reads pre-serialised JSON, spread over the readers', async () => {
    const db = await openDb({ readers: 3 });
    await db.write(fixture.append, [msg(0), msg(1)]);
    const pages = await Promise.all(
      Array.from({ length: 6 }, () => db.read(fixture.page, { chatId: 'c', before: 9, limit: 5 })),
    );
    for (const page of pages)
      expect(JSON.parse(page).map((e: { seq: number }) => e.seq)).toEqual([1, 0]);
    const ids = new Set(
      await Promise.all(Array.from({ length: 12 }, () => db.read(fixture.whoami, {}))),
    );
    expect(ids.size).toBeGreaterThan(1);
  });

  it('rejects a read that fails', async () => {
    const db = await openDb();
    await expect(db.read(fixture.fail, { message: 'bad read' })).rejects.toThrow('bad read');
  });

  it('refuses to open on a startup failure and leaves no thread behind', async () => {
    migratedDb(dir.file()).exec(`PRAGMA user_version = ${NEWER_VERSION}`);
    await expect(
      Database.open({ path: dir.file(), modules: [FIXTURE_MODULE], onFatal: vi.fn() }),
    ).rejects.toThrow(`schema ${NEWER_VERSION}`);
  });

  it('refuses to open when only the readers fail', async () => {
    await expect(
      Database.open({
        path: dir.file(),
        modules: [FIXTURE_MODULE, 'file:///nonexistent/x.js'],
        onFatal: vi.fn(),
      }),
    ).rejects.toThrow();
  });

  it('finishes queued writes before closing, then refuses more', async () => {
    const db = await Database.open({
      path: dir.file(),
      modules: [FIXTURE_MODULE],
      onFatal: vi.fn(),
    });
    const queued = Array.from({ length: 5 }, (_, i) => db.write(fixture.append, [msg(i)]));
    const closing = db.close();
    await Promise.all(queued);
    await closing;
    await expect(db.write(fixture.append, [msg(9)])).rejects.toThrow('closed');
    await expect(db.read(fixture.page, { chatId: 'c', before: 9, limit: 5 })).rejects.toThrow(
      'closed',
    );
    expect(migratedDb(dir.file()).prepare('SELECT count(*) AS n FROM events').get()).toEqual({
      n: 5,
    });
  });

  it('waits for in-flight reads when closing', async () => {
    const db = await Database.open({
      path: dir.file(),
      modules: [FIXTURE_MODULE],
      onFatal: vi.fn(),
    });
    const read = db.read(fixture.roster, { limit: 5 });
    await db.close();
    expect(await read).toBe('[]');
  });

  it('on a worker crash: reports it once, rejects what was pending, and fails every later call', async () => {
    const onFatal = vi.fn();
    const db = await openDb({ onFatal });
    const pending = db.read(fixture.die, {});
    await expect(pending).rejects.toThrow('exited');
    expect(onFatal).toHaveBeenCalledTimes(1);
    await expect(db.write(fixture.append, [msg(0)])).rejects.toThrow('database failed');
    await expect(db.read(fixture.roster, { limit: 1 })).rejects.toThrow('database failed');
    await db.close();
  });

  it('on a writer crash: rejects the batch in flight and the queue behind it', async () => {
    const onFatal = vi.fn();
    const db = await openDb({ onFatal });
    const writes = [db.write(fixture.die, {}), db.write(fixture.append, [msg(0)])];
    const results = await Promise.allSettled(writes);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });
});

describe('exitOnFatal', () => {
  it('logs fatally and exits non-zero', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const logger = { fatal: vi.fn() };
    exitOnFatal(logger)(new Error('x'));
    expect(logger.fatal).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });
});
