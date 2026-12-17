import { describe, expect, it, vi } from 'vitest';
import { runBatch } from '../../src/db/batch.js';
import { Tx } from '../../src/db/tx.js';
import './fixture.js';
import { fixture } from './fixture.js';
import { migratedDb, useTempDir } from './helpers.js';

const dir = useTempDir();
const job = (id: number, op: string, params: unknown) => ({ id, op, params });
const msg = (seq: number) => ({ chatId: 'c', seq, body: {} });

describe('runBatch', () => {
  it('commits every job together and reports how many shared the commit', () => {
    const db = migratedDb(dir.file());
    const outcome = runBatch(new Tx(db), [
      job(0, fixture.append, [msg(0), msg(1)]),
      job(1, fixture.append, [msg(2)]),
    ]);
    expect(outcome).toEqual({
      size: 2,
      results: [
        { id: 0, ok: true, value: 2 },
        { id: 1, ok: true, value: 1 },
      ],
    });
    expect(db.prepare('SELECT count(*) AS n FROM events').get()).toEqual({ n: 3 });
  });

  it('takes a failing job out alone, undoing its partial writes and keeping its neighbours', () => {
    const db = migratedDb(dir.file());
    const { results } = runBatch(new Tx(db), [
      job(0, fixture.append, [msg(0)]),
      job(1, fixture.append, [msg(1), msg(1)]),
      job(2, fixture.fail, { message: 'nope' }),
      job(3, fixture.append, [msg(2)]),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, false, false, true]);
    expect(results[2]).toEqual({ id: 2, ok: false, error: { message: 'nope' } });
    expect(db.prepare('SELECT seq FROM events ORDER BY seq').all()).toEqual([
      { seq: 0 },
      { seq: 2 },
    ]);
  });

  it('fails an unknown op as that job', () => {
    const db = migratedDb(dir.file());
    const { results } = runBatch(new Tx(db), [job(0, 'nobody.knows', {})]);
    expect(results).toEqual([{ id: 0, ok: false, error: { message: 'unknown op nobody.knows' } }]);
  });

  it('rolls the whole batch back and throws when the commit fails', () => {
    const exec = vi.fn((sql: string) => {
      if (sql === 'COMMIT') throw new Error('disk full');
    });
    const tx = { db: { exec } } as unknown as Tx;
    expect(() => runBatch(tx, [])).toThrow('disk full');
    expect(exec).toHaveBeenLastCalledWith('ROLLBACK');
  });
});

describe('Tx', () => {
  it('reads one row, or nothing', () => {
    const db = migratedDb(dir.file());
    const tx = new Tx(db);
    runBatch(tx, [job(0, fixture.upsertChat, { chatId: 'a', row: {} })]);
    expect(tx.get(fixture.roster, { limit: 1 })).toBeUndefined();
    expect(tx.get(fixture.byJob, { jobId: 'none', limit: 1 })).toBeUndefined();
  });
});
