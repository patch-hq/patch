import { describe, expect, it } from 'vitest';
import {
  migratingLine,
  migrationRetryMs,
  readMigrating,
  type MigratingStatus,
} from '../src/index.js';

const status = (over: Partial<MigratingStatus> = {}): MigratingStatus => ({
  phase: 'importing',
  chatsDone: 4210,
  chatsTotal: 18691,
  bytesDone: 0,
  bytesTotal: 0,
  tick: 1,
  ...over,
});

describe('migration status', () => {
  it('says how far the records have got on one line', () => {
    expect(migratingLine(status())).toBe('Updating records · 4,210 of 18,691 chats');
  });
  it('says only that it is updating until the chats are counted', () => {
    expect(migratingLine(status({ phase: 'idle', chatsDone: 0, chatsTotal: 0 }))).toBe(
      'Updating records',
    );
  });
  it('says so when it failed', () => {
    expect(migratingLine(status({ phase: 'failed' }))).toBe('Updating records failed');
  });
  it('reads the status from a migrating body and from nothing else', () => {
    expect(readMigrating({ ok: true, migrating: status() })?.chatsTotal).toBe(18691);
    expect(readMigrating({ ok: true, version: '1' })).toBeUndefined();
    expect(readMigrating({ migrating: { phase: 'x' } })).toBeUndefined();
    expect(readMigrating('migrating')).toBeUndefined();
  });
  it('waits what Retry-After says, else the gate interval', () => {
    expect(migrationRetryMs('7')).toBe(7000);
    expect(migrationRetryMs(null)).toBe(5000);
    expect(migrationRetryMs('soon')).toBe(5000);
  });
});
