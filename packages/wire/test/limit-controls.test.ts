import { describe, it, expect } from 'vitest';
import { accountChoice } from '../src/accountChoice.js';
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
  currentProviderId: 'claude',
  overageBlocked: true,
};

describe('limitControls', () => {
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
  const secrets = {
    claude: ['work', 'home'].map((id) => ({ id, label: id, connected: true })),
    codex: [],
    providerKeys: [],
  } as never;
  const view = (
    over: Record<string, unknown> = {},
    o: { pinned?: string | null; rows?: AccountUsageRow[] } = {},
  ) => {
    const rows = o.rows ?? [row('claude', 'work', true), row('claude', 'home', false)];
    return limitCardView({
      limit: limit(over),
      choice: accountChoice({
        pinnedId: o.pinned ?? null,
        ranOnId: 'work',
        model: 'claude-sonnet-5',
        hostId: null,
        secrets,
        rows,
        now: NOW,
        formatAt,
      }),
      now: NOW,
      formatAt,
      currentProviderId: 'claude',
      rows,
    });
  };

  it('counts down to a stated reset, naming the account the chat is set to', () => {
    const v = view({ resetsAt: NOW + 16 * 60_000 }, { pinned: 'work' });
    expect(v.heading).toBe('Session limit · work');
    expect(v.countdown).toBe(`Resets in 16 min · at ${NOW + 16 * 60_000}`);
  });
  it('invents no reset when none was stated, and epoch 0 is none', () => {
    expect(view().countdown).toBeNull();
    expect(view({ resetsAt: 0 }).countdown).toBeNull();
  });
  it('names an unknown scope a usage limit', () => {
    expect(view({ scope: 'unknown' }).heading).toBe('Usage limit · every account');
  });

  it('an Automatic chat names every account, carries on by itself and offers no move', () => {
    const v = view({ resetsAt: NOW + 60_000 });
    expect(v.heading).toBe('Session limit · every account');
    expect(v.next).toBe('Carries on by itself on the first account back.');
    expect(v.moves).toEqual([]);
  });
  it('a pinned chat offers Automatic, then each other account with usage left, never its own', () => {
    const v = view({ resetsAt: NOW + 60_000 }, { pinned: 'work' });
    expect(v.next).toBe('Set to work, so it waits for it.');
    expect(v.moves.map((m) => m.id)).toEqual([null, 'home']);
  });
  it('after a move the card names the new account and no longer offers it', () => {
    const v = view(
      {},
      { pinned: 'home', rows: [row('claude', 'work', false), row('claude', 'home', true)] },
    );
    expect(v.heading).toBe('Session limit · home');
    expect(v.moves.map((m) => m.id)).toEqual([null, 'work']);
  });
  it('a pinned chat offers no account that is itself out, only Automatic', () => {
    const v = view(
      {},
      { pinned: 'work', rows: [row('claude', 'work', true), row('claude', 'home', true)] },
    );
    expect(v.moves.map((m) => m.id)).toEqual([null]);
    expect(v.providers).toEqual([]);
    expect(v.extraUsage).toBe(false);
  });
  it('once the reset has passed it says it is carrying on', () => {
    const v = view({ resetsAt: NOW - 1000 });
    expect(v.countdown).toBeNull();
    expect(v.next).toBe('Credit is back. Carrying on now.');
  });
});
