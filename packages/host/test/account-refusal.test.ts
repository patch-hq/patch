import { describe, expect, it, vi } from 'vitest';
import { accountOrderMismatch } from '../src/accounts/accountOrder.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import { isAccountExhausted, recordRefusal } from '../src/accounts/refusal.js';

describe('isAccountExhausted', () => {
  it('reads a rejected quota, a billing error and an account window from structure', () => {
    expect(isAccountExhausted({ kind: 'rate_limit', status: 'rejected' })).toBe(true);
    expect(isAccountExhausted({ kind: 'billing_error' })).toBe(true);
    expect(isAccountExhausted({ kind: 'usage_limit_exceeded' })).toBe(true);
    expect(isAccountExhausted({ kind: 'rate_limit', rateLimitType: 'five_hour' })).toBe(true);
  });
  it('does not call a burst 429 or an allowed status an exhausted account, nor take words for it', () => {
    expect(isAccountExhausted({ kind: 'rate_limit' })).toBe(false);
    expect(isAccountExhausted({ status: 'allowed' }, { probeBlocked: true })).toBe(false);
    expect(isAccountExhausted(undefined)).toBe(false);
  });
  it('trusts the usage probe when the provider said nothing structured', () => {
    expect(isAccountExhausted(undefined, { probeBlocked: true })).toBe(true);
  });
});

describe('recordRefusal', () => {
  it('records the stated reset, and a billing error as out of credit', () => {
    const ledger = new AccountLedger();
    const reset = Date.now() + 60_000;
    expect(recordRefusal(ledger, 'a', 'spend limit', { resetsAt: reset })).toBe(true);
    expect(ledger.get('a')).toMatchObject({ kind: 'limit', source: 'refusal', until: reset });
    recordRefusal(ledger, 'b', 'no credit', { kind: 'billing_error' });
    expect(ledger.get('b')).toMatchObject({ kind: 'out' });
  });

  it('learns nothing from a refusal of an account already known to be spent', () => {
    const ledger = new AccountLedger();
    recordRefusal(ledger, 'a', 'first', undefined);
    const at = ledger.get('a')!.at;
    expect(recordRefusal(ledger, 'a', 'again', undefined)).toBe(false);
    expect(ledger.get('a')).toMatchObject({ at, reason: 'first' });
    expect(recordRefusal(ledger, 'a', 'with a reset', { resetsAt: Date.now() + 5_000 })).toBe(true);
  });

  it('holds a refusal that states no reset for the provider’s hold, then lets the account back', () => {
    vi.useFakeTimers();
    const ledger = new AccountLedger();
    const lifted = vi.fn();
    ledger.onLift(lifted);
    recordRefusal(ledger, 'acp', 'rate limited', undefined, 3_600_000);
    expect(ledger.get('acp')?.until).toBe(Date.now() + 3_600_000);
    vi.advanceTimersByTime(3_600_000);
    expect(ledger.get('acp')).toBeUndefined();
    expect(lifted).toHaveBeenCalledWith(['acp']);
    vi.useRealTimers();
  });
});

describe('accountOrderMismatch — a reorder must name each held account exactly once', () => {
  const held = ['a', 'b', 'c'];
  it('accepts any permutation of exactly the held accounts', () => {
    expect(accountOrderMismatch(held, ['c', 'a', 'b'])).toBeUndefined();
  });
  it('names what is wrong: unknown, left out, repeated', () => {
    expect(accountOrderMismatch(held, ['a', 'b', 'c', 'x'])).toContain('not held on this host: x');
    expect(accountOrderMismatch(held, ['a', 'b'])).toContain('left out: c');
    expect(accountOrderMismatch(held, ['a', 'a', 'b', 'c'])).toContain('named more than once: a');
    expect(accountOrderMismatch([], ['a'])).toContain('holds: none');
  });
});
