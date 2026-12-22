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
    ledger.creditSeen('work', T0 + 1, ['unscoped']);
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
    expect(ledger.creditSeen('a', T0 - 1, ['unscoped'])).toEqual([]);
    expect(ledger.get('a')).toBeDefined();
    expect(ledger.creditSeen('a', T0 + 1_000, ['unscoped'])).toEqual(['a']);
    ledger.mark('cap', { kind: 'cap', source: 'cap', pool: 'cap', reason: 'cap' });
    expect(ledger.creditSeen('cap', T0 + 5_000, ['cap', 'unscoped'])).toEqual([]);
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

  it('discards a file whose entries name no pool, rather than guessing one', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'ledger.json');
    writeFileSync(path, JSON.stringify([{ accountId: 'a', reason: 'r', at: T0 }]));
    expect(readLedgerFile(path)).toEqual([]);
    const entry: LedgerEntry = {
      accountId: 'a',
      reason: 'r',
      at: T0,
      kind: 'limit',
      source: 'refusal',
      pool: 'week',
    };
    writeLedgerFile(path, [entry]);
    expect(readLedgerFile(path)).toEqual([entry]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toHaveLength(1);
  });

  describe('by pool', () => {
    const MODEL = 'claude-fable-5-2';
    const JAN = T0 + 10 * 86_400_000;
    const credits = {
      kind: 'limit',
      source: 'refusal',
      pool: 'credits',
      model: MODEL,
      reason: 'Fable 5.2 requires usage credits',
      until: JAN,
    } as const;

    it('a reading that does not measure the model-credit pool cannot lift its refusal', () => {
      const ledger = new AccountLedger();
      ledger.mark('a', credits);
      vi.setSystemTime(T0 + 650);
      // The probe measures the windows and Anthropic's overall verdict: all healthy.
      expect(ledger.creditSeen('a', T0 + 650, ['session', 'week', 'unscoped'])).toEqual([]);
      expect(ledger.blocking('a', MODEL)).toMatchObject({ pool: 'credits', until: JAN });
    });

    it('the credit pool belongs to its model: another model on the account runs', () => {
      const ledger = new AccountLedger();
      ledger.mark('a', credits);
      expect(ledger.blocking('a', 'claude-haiku-5-5')).toBeUndefined();
      expect(ledger.blocking('a', MODEL)).toBeDefined();
    });

    it('a reading lifts the windows it measured and leaves the others', () => {
      const ledger = new AccountLedger();
      ledger.mark('a', { ...refusal, pool: 'session' });
      ledger.mark('a', { ...refusal, pool: 'week' });
      vi.setSystemTime(T0 + 10);
      ledger.creditSeen('a', T0 + 10, ['session']);
      expect(ledger.entries().map((e) => e.pool)).toEqual(['week']);
    });

    it('a credit refusal clears at its reset, on a completed turn, on resume, or on a new credential', () => {
      const ledger = new AccountLedger({
        poolOf: (id) => (id === 'a' || id === 'b' ? ['a', 'b'] : [id]),
      });
      const lapsed = vi.fn();
      ledger.onLift(lapsed);
      ledger.mark('a', credits);
      vi.advanceTimersByTime(10 * 86_400_000);
      expect(lapsed).toHaveBeenCalledTimes(1);
      expect(ledger.blocking('a', MODEL)).toBeUndefined();

      ledger.mark('a', { ...credits, until: undefined });
      expect(ledger.worked('b', 'claude-haiku-5-5')).toEqual([]);
      expect(ledger.worked('b', MODEL)).toEqual(['a', 'b']);

      ledger.mark('a', credits);
      expect(ledger.forgetMarks(['a'])).toEqual(['a', 'b']);
      expect(ledger.entries()).toEqual([]);

      ledger.mark('a', credits);
      expect(ledger.clear('a')).toBe(true);
    });

    it('a refused credential is its own account’s, and a cap is not forgotten on resume', () => {
      const ledger = new AccountLedger({ poolOf: () => ['a', 'b'] });
      expect(
        ledger.mark('a', { kind: 'out', source: 'refusal', pool: 'signin', reason: 'x' }),
      ).toEqual(['a']);
      ledger.mark('a', { kind: 'cap', source: 'cap', pool: 'cap', reason: 'cap' });
      ledger.forgetMarks(['a']);
      expect(ledger.entries().map((e) => e.pool)).toEqual(['cap']);
    });
  });
});
