import { describe, it, expect } from 'vitest';
import {
  limitCardView,
  limitControls,
  formatSpanShort,
  LIMIT_NAME,
  type AccountUsageRow,
} from '../src/limit-controls.js';

const NOW = Date.parse('2026-10-21T14:44:00Z');
const OUT = { session: { status: 'rejected' as const, resetsAt: NOW + 3_600_000 } };
const row = (providerId: 'claude' | 'codex', accountId: string, out: boolean): AccountUsageRow => ({
  key: `${providerId}:${accountId}`,
  providerId,
  accountId,
  label: accountId,
  backend: providerId,
  title: accountId,
  usage: out ? OUT : undefined,
});
const base = {
  now: NOW,
  currentAccountId: 'work',
  currentProviderId: 'claude',
  overageBlocked: true,
};

describe('limitControls', () => {
  it('another account with usage left can be moved to', () => {
    const c = limitControls({
      ...base,
      rows: [row('claude', 'work', true), row('claude', 'home', false)],
    });
    expect(c.account.options.map((o) => o.id)).toEqual(['home']);
  });
  it('no other account has usage left -> disabled with the reason', () => {
    const c = limitControls({
      ...base,
      rows: [row('claude', 'work', true), row('claude', 'home', true)],
    });
    expect(c.account).toMatchObject({ enabled: false, reason: 'No other account has usage left' });
  });
  it('lists every connected provider with usage left, not a fixed pair', () => {
    const c = limitControls({
      ...base,
      rows: [row('claude', 'work', true), row('codex', 'gpt', false)],
    });
    expect(c.provider.options.map((o) => o.id)).toEqual(['codex']);
  });
  it('providers all out -> disabled with the reason', () => {
    const c = limitControls({
      ...base,
      rows: [row('claude', 'work', true), row('codex', 'gpt', true)],
    });
    expect(c.provider).toMatchObject({
      enabled: false,
      reason: 'No other provider has usage left',
    });
  });
  it('extra usage is a way there only while it is off', () => {
    expect(limitControls({ ...base, rows: [] }).extraUsage.enabled).toBe(true);
    expect(limitControls({ ...base, overageBlocked: false, rows: [] }).extraUsage).toMatchObject({
      enabled: false,
      reason: 'Extra usage is already on',
    });
  });
  it('formats short spans', () => {
    expect(formatSpanShort(16 * 60_000)).toBe('16 min');
    expect(formatSpanShort(125 * 60_000)).toBe('2 h 5 min');
    expect(formatSpanShort(50 * 3_600_000)).toBe('2 d 2 h');
  });
});

describe('limitControls with a single account', () => {
  it('says there is no other account, and no other provider, and why', () => {
    const c = limitControls({ ...base, rows: [row('claude', 'work', true)] });
    expect(c.onlyAccount).toBe(true);
    expect(c.account.enabled).toBe(false);
    expect(c.account.reason).toMatch(/Only one account is connected/);
    expect(c.provider.reason).toMatch(/No other provider is connected/);
  });
  it('a second account that is also out is not "only one account"', () => {
    const c = limitControls({
      ...base,
      rows: [row('claude', 'work', true), row('claude', 'home', true)],
    });
    expect(c.onlyAccount).toBe(false);
    expect(c.account.reason).toBe('No other account has usage left');
  });
});

describe('LIMIT_NAME', () => {
  // The headline names a pool a person SPENDS. Overage is the overflow that
  // covers for one of these, so it is not in this map at all — naming it as
  // the limit reached produced "Extra usage limit on Default".
  it('names each pool the way someone would say it', () => {
    expect(LIMIT_NAME.session).toBe('session limit');
    expect(LIMIT_NAME.week).toBe('weekly limit');
    expect(LIMIT_NAME.unknown).toBe('usage limit');
    expect(Object.keys(LIMIT_NAME)).not.toContain('overage');
  });
});

describe('limitCardView', () => {
  const formatAt = (ms: number): string => `at ${ms}`;
  const limit = (over: Record<string, unknown> = {}) =>
    ({
      scope: 'session',
      next: 'resume_at_reset',
      message: '',
      accountId: 'work',
      ...over,
    }) as never;
  const view = (
    over: Record<string, unknown> = {},
    o: { pinned?: string | null; rows?: AccountUsageRow[] } = {},
  ) =>
    limitCardView({
      limit: limit(over),
      now: NOW,
      formatAt,
      pinnedAccountId: o.pinned ?? null,
      currentProviderId: 'claude',
      rows: o.rows ?? [row('claude', 'work', true), row('claude', 'home', false)],
    });

  it('counts down to a stated reset, naming the account', () => {
    const v = view({ resetsAt: NOW + 16 * 60_000, accountLabel: 'work' });
    expect(v.heading).toBe('Session limit · work');
    expect(v.countdown).toBe(`Resets in 16 min · at ${NOW + 16 * 60_000}`);
  });
  it('invents no reset when none was stated, and epoch 0 is none', () => {
    expect(view().countdown).toBeNull();
    expect(view({ resetsAt: 0 }).countdown).toBeNull();
  });
  it('names an unknown scope a usage limit', () => {
    expect(view({ scope: 'unknown' }).heading).toBe('Usage limit');
  });

  it('an Automatic chat says it carries on by itself and offers no move: it walks the accounts', () => {
    const v = view({ resetsAt: NOW + 60_000 });
    expect(v.next).toBe('Carries on by itself on the first account with credit.');
    expect(v.moves).toEqual([]);
  });
  it('a pinned chat says it stays on its account, and a move says plainly that it changes the chat', () => {
    const v = view({ resetsAt: NOW + 60_000, accountLabel: 'work' }, { pinned: 'work' });
    expect(v.next).toBe(
      'This chat stays on work and carries on by itself when it has credit again.',
    );
    expect(v.moves).toEqual([{ id: 'home', label: 'home', text: 'Move this chat to home' }]);
  });
  it('a pinned chat with no other account that has credit offers nothing to press', () => {
    const v = view(
      {},
      { pinned: 'work', rows: [row('claude', 'work', true), row('claude', 'home', true)] },
    );
    expect(v.moves).toEqual([]);
    expect(v.providers).toEqual([]);
    expect(v.extraUsage).toBe(false);
  });
  it('once the reset has passed it says it is carrying on', () => {
    const v = view({ resetsAt: NOW - 1000 });
    expect(v.countdown).toBeNull();
    expect(v.next).toBe('Credit is back. Carrying on now.');
  });
});
