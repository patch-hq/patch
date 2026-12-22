import { describe, expect, it } from 'vitest';
import type { AccountStrategy } from '@patch/wire';
import {
  AccountChooser,
  AccountDirectory,
  waitText,
  type HeldAccount,
} from '../src/accounts/accountChoice.js';
import { AccountLedger } from '../src/accounts/ledger.js';

const refusal = { kind: 'limit', source: 'refusal', reason: 'refused' } as const;

function setup(accounts: HeldAccount[], strategy: AccountStrategy = 'priority') {
  const directory = new AccountDirectory();
  directory.register('claude', {
    held: () => accounts,
    strategy: () => strategy,
    elsewhere: (id) => (id === 'abroad' ? 'held on another host' : undefined),
  });
  const ledger = new AccountLedger({ poolOf: (id) => directory.poolOf(id) });
  return { ledger, chooser: new AccountChooser(directory, ledger) };
}
const acct = (id: string, extra: Partial<HeldAccount> = {}): HeldAccount => ({
  id,
  label: id.toUpperCase(),
  connected: true,
  ...extra,
});
const ids = [acct('a'), acct('b'), acct('c')];
const on = (choice: ReturnType<AccountChooser['choose']>) =>
  'account' in choice ? choice.account.id : choice;

describe('AccountChooser', () => {
  it('walks the order and skips what the ledger holds, never returning a spent account', () => {
    const { chooser, ledger } = setup(ids);
    expect(on(chooser.choose({ scope: 'claude' }))).toBe('a');
    ledger.mark('a', refusal);
    expect(on(chooser.choose({ scope: 'claude' }))).toBe('b');
    ledger.mark('b', refusal);
    ledger.mark('c', { ...refusal, until: Date.now() + 60_000 });
    expect(chooser.choose({ scope: 'claude' })).toEqual({
      waitingOn: {
        accountId: 'c',
        label: 'C',
        kind: 'limit',
        resetsAt: expect.any(Number),
        pinned: false,
      },
    });
  });

  it('keeps a pinned chat on its account, auto or not, and waits there when it is spent', () => {
    const { chooser, ledger } = setup([acct('a'), acct('b', { auto: false })]);
    expect(on(chooser.choose({ scope: 'claude', pin: 'b' }))).toBe('b');
    ledger.mark('b', refusal);
    const choice = chooser.choose({ scope: 'claude', pin: 'b' });
    expect(choice).toMatchObject({ waitingOn: { accountId: 'b', pinned: true } });
    expect('waitingOn' in choice && waitText(choice.waitingOn)).toBe(
      'Pinned to B, which is limited and states no reset.',
    );
  });

  it('leaves auto-off accounts out of the order, and ignores a pin it does not hold', () => {
    const { chooser } = setup([acct('a', { auto: false }), acct('b')]);
    expect(on(chooser.choose({ scope: 'claude' }))).toBe('b');
    expect(on(chooser.choose({ scope: 'claude', pin: 'removed' }))).toBe('b');
    expect(chooser.choose({ scope: 'claude', pin: 'abroad' })).toEqual({
      refused: { kind: 'absent', reason: 'held on another host' },
    });
  });

  it('refuses with the sign-in reason when nothing is connected', () => {
    const { chooser } = setup([acct('a', { connected: false, signedOut: 'A is signed out.' })]);
    expect(chooser.choose({ scope: 'claude' })).toEqual({
      refused: { kind: 'signed_out', reason: 'A is signed out.' },
    });
    expect(setup([acct('a', { auto: false })]).chooser.choose({ scope: 'claude' })).toMatchObject({
      refused: { reason: 'No account is set to switch to automatically' },
    });
  });

  it('treats accounts in one pool as one: marking one waits on both', () => {
    const { chooser, ledger } = setup([acct('a', { pool: 'org' }), acct('b', { pool: 'org' })]);
    ledger.mark('a', refusal);
    expect(chooser.choose({ scope: 'claude' })).toMatchObject({ waitingOn: { kind: 'limit' } });
  });

  it('moves a round-robin on only when a turn starts', () => {
    const { chooser } = setup(ids, 'round-robin');
    expect(on(chooser.choose({ scope: 'claude', starting: true }))).toBe('a');
    expect(on(chooser.choose({ scope: 'claude' }))).toBe('b');
    expect(on(chooser.choose({ scope: 'claude' }))).toBe('b');
    expect(on(chooser.choose({ scope: 'claude', starting: true }))).toBe('b');
    expect(on(chooser.choose({ scope: 'claude', starting: true, pin: 'a' }))).toBe('a');
    expect(on(chooser.choose({ scope: 'claude' }))).toBe('c');
  });

  it('orders by soonest weekly reset and least use, unread accounts last', () => {
    const soonest = setup(
      [acct('a', { weekResetsAt: 9 }), acct('b'), acct('c', { weekResetsAt: 3 })],
      'soonest-reset',
    );
    expect(on(soonest.chooser.choose({ scope: 'claude' }))).toBe('c');
    const least = setup(
      [acct('a', { utilization: 0.8 }), acct('b', { utilization: 0.1 }), acct('c')],
      'least-used',
    );
    expect(on(least.chooser.choose({ scope: 'claude' }))).toBe('b');
  });

  it('keeps a spreading strategy on the session account while it has credit', () => {
    const { chooser, ledger } = setup(ids, 'least-used');
    expect(on(chooser.choose({ scope: 'claude', sessionAccount: 'c' }))).toBe('c');
    ledger.mark('c', refusal);
    expect(on(chooser.choose({ scope: 'claude', sessionAccount: 'c' }))).toBe('a');
    expect(on(setup(ids).chooser.choose({ scope: 'claude', sessionAccount: 'c' }))).toBe('a');
  });

  it('applies the caller filter to every candidate', () => {
    const { chooser } = setup([acct('a', { billsDollars: true }), acct('b')]);
    expect(on(chooser.choose({ scope: 'claude', accepts: (a) => !a.billsDollars }))).toBe('b');
  });

  it('words each wait, naming the cap and the missing reset', () => {
    const w = { accountId: 'a', label: 'A', pinned: false };
    expect(waitText({ ...w, kind: 'out' })).toBe(
      'No account this chat may use has credit. A is out of credit.',
    );
    expect(waitText({ ...w, kind: 'cap', resetsAt: Date.UTC(2030, 0, 1) })).toBe(
      'No account this chat may use has credit. A is at its monthly spending cap until 2030-01-01T00:00:00Z.',
    );
  });
});
