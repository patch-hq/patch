// spec/10 § Choosing an account, § Spending caps — where a turn may run when
// Bedrock accounts are in play. A capped Bedrock account is never handed out:
// no provider would refuse a turn on it, so "let the provider say no" would
// spend past the cap. A lock to an account held on another host is refused,
// while a lock to an account since removed still follows the strategy.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AccountStrategy } from '@patch/wire';
import {
  AccountChooser,
  AccountDirectory,
  waitText,
  type HeldAccount,
} from '../src/accounts/accountChoice.js';
import { BedrockCaps } from '../src/accounts/claudeCaps.js';
import { AccountLedger } from '../src/accounts/ledger.js';
import { bedrockCappedWith, pendingBedrockSpendUsd } from '../src/bedrockAccounts.js';
import { Outbox } from '../src/outbox.js';

const NOW = Date.UTC(2026, 10, 23, 12);

function host(accounts: HeldAccount[], strategy: AccountStrategy = 'priority') {
  const directory = new AccountDirectory();
  directory.register('claude', {
    held: () => accounts,
    strategy: () => strategy,
    elsewhere: (id) => (id === 'bedrock-elsewhere' ? 'held on another host' : undefined),
  });
  const ledger = new AccountLedger({ poolOf: (id) => directory.poolOf(id) });
  return { ledger, chooser: new AccountChooser(directory, ledger) };
}
const held = (id: string, extra: Partial<HeldAccount> = {}): HeldAccount => ({
  id,
  label: id,
  connected: true,
  ...extra,
});

describe('a capped Bedrock account', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const pending: ReturnType<Outbox['pending']> = [];
  const spend = (spentUsd: number) => ({
    id: 'bed',
    bedrock: { monthlyCapUsd: 100, spentUsd, spentMonth: '2026-11' },
  });

  it('is entered in the ledger until the first of next month, and never run, pinned or not', () => {
    const { ledger, chooser } = host([
      held('oauth', { auto: false }),
      held('bed', { auto: false }),
    ]);
    new BedrockCaps(ledger, () => pending).sync([spend(100) as never]);
    expect(ledger.get('bed')).toMatchObject({
      kind: 'cap',
      source: 'cap',
      until: Date.UTC(2026, 11, 1),
    });
    expect(chooser.choose({ scope: 'claude', pin: 'bed', starting: true })).toMatchObject({
      waitingOn: { accountId: 'bed', kind: 'cap', pinned: true },
    });
    vi.advanceTimersByTime(Date.UTC(2026, 11, 1) - NOW);
    expect(chooser.choose({ scope: 'claude', pin: 'bed' })).toMatchObject({
      account: { id: 'bed' },
    });
  });

  it('is ready at once when the cap is raised above the spend, and a refusal is not lifted by that', () => {
    const { ledger } = host([held('bed'), held('other')]);
    const caps = new BedrockCaps(ledger, () => pending);
    caps.sync([spend(100) as never]);
    const lifted = vi.fn();
    ledger.onLift(lifted);
    caps.sync([spend(50) as never]);
    expect(ledger.get('bed')).toBeUndefined();
    expect(lifted).toHaveBeenCalledWith(['bed']);
    ledger.mark('other', { kind: 'limit', source: 'refusal', reason: 'x' });
    caps.sync([{ id: 'other' }]);
    expect(ledger.get('other')).toBeDefined();
  });

  it('with every subscription spent, an Automatic turn waits, on the account that returns first', () => {
    const { ledger, chooser } = host([held('bed'), held('oauth')]);
    new BedrockCaps(ledger, () => pending).sync([spend(100) as never]);
    ledger.mark('oauth', {
      kind: 'limit',
      source: 'refusal',
      reason: 'limit',
      until: NOW + 3_600_000,
    });
    expect(chooser.choose({ scope: 'claude' })).toMatchObject({
      waitingOn: { accountId: 'oauth', resetsAt: NOW + 3_600_000 },
    });
  });

  it('says it is the monthly cap, names the account, and when it lifts', () => {
    const { ledger, chooser } = host([held('Work AWS')]);
    new BedrockCaps(ledger, () => pending).sync([{ ...spend(100), id: 'Work AWS' } as never]);
    const choice = chooser.choose({ scope: 'claude' });
    expect('waitingOn' in choice && waitText(choice.waitingOn)).toBe(
      'No account this chat may use has credit. Work AWS is at its monthly spending cap until 2026-12-01T00:00:00Z.',
    );
  });

  it('counts spend the server has not acknowledged against the cap', () => {
    const owed = [
      {
        position: 1,
        event: { type: 'host.account_spend', hostId: 'h', accountId: 'bed', costUsd: 6, at: NOW },
      },
    ] as unknown as ReturnType<Outbox['pending']>;
    const { ledger } = host([held('bed')]);
    const caps = new BedrockCaps(ledger, () => owed);
    expect(caps.remainingUsd(spend(95) as never, NOW)).toBe(-1);
    caps.sync([spend(95) as never]);
    expect(ledger.get('bed')).toBeDefined();
  });
});

describe('a chat locked to an account this host does not hold', () => {
  it('is refused when the account is a Bedrock account on another host', () => {
    const { chooser } = host([held('sub')]);
    expect(chooser.choose({ scope: 'claude', pin: 'bedrock-elsewhere' })).toEqual({
      refused: { kind: 'absent', reason: 'held on another host' },
    });
  });

  it('follows the strategy when the account was removed', () => {
    const { chooser } = host([held('sub')]);
    expect(chooser.choose({ scope: 'claude', pin: 'removed' })).toMatchObject({
      account: { id: 'sub' },
    });
  });
});

describe('no account set to switch to automatically', () => {
  it('is refused, rather than run on the store’s default', () => {
    const { chooser } = host([held('oauth', { auto: false }), held('bed', { auto: false })]);
    expect(chooser.choose({ scope: 'claude' })).toMatchObject({
      refused: { reason: 'No account is set to switch to automatically' },
    });
  });
});

describe('spend the server has not acknowledged', () => {
  const bedrock = { monthlyCapUsd: 100, spentUsd: 95, spentMonth: '2026-11' };
  let spendSeq = 0;
  const spendEvent = (costUsd: number, at = NOW) => ({
    type: 'host.account_spend' as const,
    hostId: 'h1',
    accountId: 'bed',
    spendId: `spend-${(spendSeq += 1)}`,
    costUsd,
    at,
  });

  it('counts against the cap, and survives a restart while offline', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-bedrock-pending-'));
    const path = join(dir, 'outbox.jsonl');
    const logger = { warn: () => {}, error: () => {} };
    try {
      const before = new Outbox({ path, logger });
      before.append(spendEvent(3));
      before.append(spendEvent(2.5));
      // Another account's and last month's spend do not count.
      before.append({ ...spendEvent(50), accountId: 'other' });
      before.append(spendEvent(50, Date.UTC(2026, 9, 30)));
      // The host restarts with the link still down: the outbox is read back.
      const after = new Outbox({ path, logger });
      const pending = pendingBedrockSpendUsd(after.pending(), 'bed', NOW);
      expect(pending).toBe(5.5);
      expect(bedrockCappedWith(bedrock, 0, NOW)).toBe(false);
      expect(bedrockCappedWith(bedrock, pending, NOW)).toBe(true);
      // The server acknowledges it (it has added it to the spend it pushes).
      after.ack(after.pending().at(-1)!.position);
      expect(pendingBedrockSpendUsd(after.pending(), 'bed', NOW)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not count a spend the server has already added, and says when an acknowledgement lands', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-bedrock-applied-'));
    const logger = { warn: () => {}, error: () => {} };
    let acks = 0;
    try {
      const outbox = new Outbox({
        path: join(dir, 'outbox.jsonl'),
        logger,
        onAck: () => (acks += 1),
      });
      outbox.append({ ...spendEvent(3), spendId: 'a' });
      outbox.append({ ...spendEvent(3), spendId: 'b' });
      // The server committed `a` (95 already includes it) and pushed its
      // snapshot before the acknowledgement arrived: only `b` is still owed.
      const applied = ['a'];
      expect(pendingBedrockSpendUsd(outbox.pending(), 'bed', NOW, applied)).toBe(3);
      expect(bedrockCappedWith({ ...bedrock, spentUsd: 96 }, 3, NOW)).toBe(false);
      outbox.ack(outbox.pending()[0]!.position);
      expect(acks).toBe(1);
      // An acknowledgement that drops nothing new is not news.
      outbox.ack(outbox.pending()[0]!.position - 1);
      expect(acks).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
