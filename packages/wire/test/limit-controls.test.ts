import { describe, it, expect } from 'vitest';
import {
  limitCardView,
  limitControls,
  limitNextText,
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
  resetsAt: NOW + 16 * 60_000,
  currentAccountId: 'work',
  currentProviderId: 'claude',
  overageBlocked: true,
  formatAt: (at: number) => `at ${at}`,
};

describe('limitControls', () => {
  it('Send waits for the reset and says when', () => {
    const c = limitControls({ ...base, rows: [row('claude', 'work', true)] });
    expect(c.send.enabled).toBe(false);
    expect(c.send.reason).toMatch(/^Available at /);
  });
  it('Send is the main button after the reset when nothing else can help', () => {
    const c = limitControls({ ...base, resetsAt: NOW - 1, rows: [row('claude', 'work', true)] });
    expect(c.send.enabled).toBe(true);
    expect(c.main).toBe('send');
  });
  it('another account with usage left enables Change account, which is the main button', () => {
    const c = limitControls({
      ...base,
      rows: [row('claude', 'work', true), row('claude', 'home', false)],
    });
    expect(c.account.options.map((o) => o.id)).toEqual(['home']);
    expect(c.main).toBe('account');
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
    expect(c.main).toBe('provider');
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

describe('limitControls — the user’s limit behaviour leads (decision 25)', () => {
  it('switch_provider makes Change provider the main button, ahead of another account', () => {
    const c = limitControls({
      ...base,
      limitNext: 'switch_provider',
      rows: [row('claude', 'work', true), row('claude', 'home', false), row('codex', 'me', false)],
    });
    expect(c.main).toBe('provider');
  });
  it('credit back makes Continue the main button, even with a reset still ahead', () => {
    const c = limitControls({
      ...base,
      creditReturned: true,
      rows: [row('claude', 'work', true), row('claude', 'home', false)],
    });
    expect(c.send.enabled).toBe(true);
    expect(c.main).toBe('send');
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

describe('limitNextText', () => {
  it('says what happens next', () => {
    expect(limitNextText('resume_at_reset', false)).toMatch(/resets/);
    expect(limitNextText('other_account', false)).toMatch(/next account/);
    expect(limitNextText('switch_provider', false)).toMatch(/switch provider/);
    expect(limitNextText('ask', true)).toMatch(/sends the message again/);
    expect(limitNextText(null, false)).toBeNull();
  });
});

describe('limitCardView', () => {
  const at = (ms: number): string => `at ${ms}`;
  const limit = (over: Record<string, unknown> = {}) =>
    ({ scope: 'session', next: 'resume_at_reset', message: '', ...over }) as never;

  it('counts down to a stated reset, naming the account', () => {
    const v = limitCardView(limit({ resetsAt: NOW + 16 * 60_000, accountLabel: 'work' }), NOW, at);
    expect(v.heading).toBe('Session limit · work');
    expect(v.countdown).toBe(`Resets in 16 min · at ${NOW + 16 * 60_000}`);
    expect(v.sendLabel).toBe('Send');
    expect(v.pastReset).toBe(false);
  });
  it('after the reset says how long ago, and that it reset', () => {
    const v = limitCardView(limit({ resetsAt: NOW - 5 * 60_000 }), NOW, at);
    expect(v.heading).toBe('Session limit reset');
    expect(v.countdown).toBe('5 min ago');
    expect(v.pastReset).toBe(true);
  });
  it('invents no reset when none was stated, and epoch 0 is none', () => {
    expect(limitCardView(limit(), NOW, at).countdown).toBeNull();
    expect(limitCardView(limit({ resetsAt: 0 }), NOW, at).resetsAt).toBeNull();
  });
  it('returned credit, or a wait for the user, says Continue', () => {
    const credit = limitCardView(limit({ creditReturned: true }), NOW, at);
    expect(credit.heading).toBe('Credit available again');
    expect(credit.sendLabel).toBe('Continue');
    expect(limitCardView(limit({ next: 'ask' }), NOW, at).sendLabel).toBe('Continue');
  });
  it('names an unknown scope a usage limit', () => {
    expect(limitCardView(limit({ scope: 'unknown' }), NOW, at).heading).toBe('Usage limit');
  });
});
