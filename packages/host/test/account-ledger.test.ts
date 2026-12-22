import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccountLedger,
  readLedgerFile,
  writeLedgerFile,
  type LedgerEntry,
} from '../src/accounts/ledger.js';

const T0 = 1_700_000_000_000;
const refusal = { kind: 'limit', source: 'refusal', reason: 'refused' } as const;

describe('AccountLedger', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it('records an account and lapses it at its stated reset, as an event', () => {
    const lapsed: string[][] = [];
    const ledger = new AccountLedger();
    ledger.onLift((ids) => lapsed.push([...ids]));
    ledger.mark('a', { ...refusal, until: T0 + 60_000 });
    expect(ledger.get('a')?.until).toBe(T0 + 60_000);
    vi.advanceTimersByTime(60_000);
    expect(ledger.get('a')).toBeUndefined();
    expect(lapsed).toEqual([['a']]);
  });

  it('marks and lifts every account in a pool together', () => {
    const ledger = new AccountLedger({
      poolOf: (id) => (id === 'work' || id === 'default' ? ['default', 'work'] : [id]),
    });
    expect(ledger.mark('default', { ...refusal, until: T0 + 5_000 })).toEqual(['default', 'work']);
    expect(ledger.get('work')?.until).toBe(T0 + 5_000);
    expect(ledger.mark('other', refusal)).toEqual(['other']);
    ledger.creditSeen('work', T0 + 1);
    expect(ledger.get('default')).toBeUndefined();
    expect(ledger.get('other')).toBeDefined();
  });

  it('keeps a stated reset when a later mark states none', () => {
    const ledger = new AccountLedger();
    ledger.mark('a', { ...refusal, until: T0 + 60_000 });
    ledger.mark('a', refusal);
    expect(ledger.get('a')?.until).toBe(T0 + 60_000);
  });

  it('treats a stated reset already past as no reset', () => {
    const ledger = new AccountLedger();
    ledger.mark('a', { ...refusal, until: T0 - 1 });
    expect(ledger.get('a')).toMatchObject({ kind: 'limit' });
    expect(ledger.get('a')?.until).toBeUndefined();
  });

  it('is lifted only by a reading taken after the refusal, and never a cap', () => {
    const ledger = new AccountLedger();
    ledger.mark('a', refusal);
    vi.setSystemTime(T0 + 1_000);
    expect(ledger.creditSeen('a', T0 - 1)).toEqual([]);
    expect(ledger.get('a')).toBeDefined();
    expect(ledger.creditSeen('a', T0 + 1_000)).toEqual(['a']);
    ledger.mark('cap', { kind: 'cap', source: 'cap', reason: 'cap' });
    expect(ledger.creditSeen('cap', T0 + 5_000)).toEqual([]);
    expect(ledger.clear('cap')).toBe(true);
  });

  it('does not let a reading replace a refusal, nor report an identical reading as a change', () => {
    const changes = vi.fn();
    const ledger = new AccountLedger();
    ledger.onChange(changes);
    ledger.mark('a', refusal);
    ledger.mark('a', { kind: 'limit', source: 'reading', reason: 'blocked' });
    expect(ledger.get('a')?.source).toBe('refusal');
    ledger.mark('b', { kind: 'limit', source: 'reading', reason: 'blocked', until: T0 + 9_000 });
    changes.mockClear();
    ledger.mark('b', { kind: 'limit', source: 'reading', reason: 'blocked', until: T0 + 9_000 });
    expect(changes).not.toHaveBeenCalled();
  });

  it('survives a restart through its file, drops what lapsed, and tolerates corruption', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'ledger.json');
    const first = new AccountLedger();
    first.onChange(() => writeLedgerFile(path, first.entries()));
    first.mark('spent', { ...refusal, until: T0 + 60_000 });
    first.mark('old', { ...refusal, until: T0 + 1_000 });
    vi.setSystemTime(T0 + 2_000);
    const restarted = new AccountLedger({ initial: readLedgerFile(path) });
    expect(restarted.get('spent')).toBeDefined();
    expect(restarted.get('old')).toBeUndefined();
    writeFileSync(path, '{not json');
    expect(readLedgerFile(path)).toEqual([]);
  });

  it('reads the older file format, which had no source', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'ledger.json');
    writeFileSync(path, JSON.stringify([{ accountId: 'a', reason: 'r', at: T0 }]));
    expect(readLedgerFile(path)).toEqual<LedgerEntry[]>([
      { accountId: 'a', reason: 'r', at: T0, kind: 'limit', source: 'refusal' },
    ]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toHaveLength(1);
  });
});
