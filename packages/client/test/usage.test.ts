import { describe, expect, it } from 'vitest';
import {
  blockingScope,
  formatAgo,
  formatTokens,
  formatUntil,
  formatUtilization,
  hostOutage,
  isBlocked,
  summariseContext,
} from '../src/index.js';

const AT = Date.UTC(2026, 8, 11, 9, 40);

describe('formatUtilization', () => {
  it('renders a fraction as a percentage', () => {
    expect(formatUtilization({ status: 'rejected', utilization: 1 })).toBe('100%');
    expect(formatUtilization({ status: 'allowed', utilization: 0.62 })).toBe('62%');
  });

  it('says — when there is no figure, rather than 0%', () => {
    expect(formatUtilization({ status: 'rejected' })).toBe('—');
    expect(formatUtilization(undefined)).toBe('—');
  });
});

describe('formatUntil', () => {
  it('counts minutes, then hours, then days', () => {
    expect(formatUntil(AT + 28 * 60_000, AT)).toBe('in 28 min');
    expect(formatUntil(AT + 3 * 3_600_000, AT)).toBe('in 3 h');
    expect(formatUntil(AT + 5 * 86_400_000, AT)).toBe('in 5 d');
  });

  it('never says "in 0 min" for an instant still ahead', () => {
    expect(formatUntil(AT + 20_000, AT)).toBe('in 1 min');
  });

  it('says now for an instant already past', () => {
    expect(formatUntil(AT - 1, AT)).toBe('now');
  });
});

describe('formatTokens', () => {
  it('reads at a glance', () => {
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(46_400)).toBe('46k');
    expect(formatTokens(12_400_000)).toBe('12M');
    expect(formatTokens(1_000_000)).toBe('1M');
    expect(formatTokens(1_250_000)).toBe('1.3M');
  });

  it('rolls a count that rounds up to 1000k over into M', () => {
    expect(formatTokens(999_600)).toBe('1M');
  });
});

describe('summariseContext', () => {
  it('draws nothing until the tokens are measured', () => {
    expect(summariseContext(null)).toBeNull();
    expect(summariseContext(undefined)).toBeNull();
  });

  it('still shows the tokens, unfilled, while the window is unknown', () => {
    expect(summariseContext({ usedTokens: 40_000, at: AT })).toEqual({
      fraction: 0,
      percent: '?',
      tokens: '40k / ?',
      level: 'unknown',
    });
  });

  it('gives the fraction, percent and figures', () => {
    expect(summariseContext({ usedTokens: 50_000, windowTokens: 200_000, at: AT })).toEqual({
      fraction: 0.25,
      percent: '25%',
      tokens: '50k / 200k',
      level: 'ok',
    });
  });

  it('warns as the window fills', () => {
    expect(summariseContext({ usedTokens: 150_000, windowTokens: 200_000, at: AT })?.level).toBe(
      'warn',
    );
    expect(summariseContext({ usedTokens: 190_000, windowTokens: 200_000, at: AT })?.level).toBe(
      'blocked',
    );
  });
});

describe('blockingScope', () => {
  it('blames the pool that ran out, never the overflow that failed to cover it', () => {
    expect(
      blockingScope({
        session: { status: 'rejected', utilization: 1 },
        overage: { status: 'rejected', disabledReason: 'org_level_disabled_until' },
      }),
    ).toBe('session');
  });

  it('a rejected overage ON ITS OWN blocks nothing — there is just no overflow', () => {
    expect(
      blockingScope({
        session: { status: 'allowed', utilization: 0.3 },
        overage: { status: 'rejected', disabledReason: 'org_level_disabled_until' },
      }),
    ).toBeUndefined();
  });

  it('is undefined when nothing is refusing', () => {
    expect(blockingScope({ session: { status: 'allowed', utilization: 0.2 } })).toBeUndefined();
  });
});

// the user's Default account is a personal subscription. "Extra usage is switched
// off for this organisation" was both untrue of it and read as an accusation
// about an account that was perfectly healthy, so the wording is pinned: one
// sentence and no organisation.

describe('hostOutage — is there any credit left on this host at all', () => {
  const spent = (resetsAt?: number) => ({
    session: { status: 'rejected' as const, utilization: 1, ...(resetsAt ? { resetsAt } : {}) },
  });
  const fine = { session: { status: 'allowed' as const, utilization: 0.3 } };

  it('reports every account when they are ALL spent, and names the first one back', () => {
    const out = hostOutage(
      [
        { id: 'a', label: 'Default', connected: true, usage: spent(AT + 3 * 3_600_000) },
        { id: 'b', label: 'work', connected: true, usage: spent(AT + 49 * 60_000) },
      ],
      AT,
    );
    expect(out?.accounts.map((a) => a.label)).toEqual(['Default', 'work']);
    // The soonest is what a person actually wants: when can I start again.
    expect(out?.soonest?.label).toBe('work');
  });

  // The three ways to be uncertain. All of them must say nothing, because a
  // banner that cries wolf is a banner nobody reads on the day it is right.
  it('says nothing while ONE account still has credit', () => {
    expect(
      hostOutage([
        { id: 'a', label: 'Default', connected: true, usage: spent(AT) },
        { id: 'b', label: 'work', connected: true, usage: fine },
      ]),
    ).toBeNull();
  });

  it('says nothing when an account has no reading yet — unknown is not spent', () => {
    expect(
      hostOutage([
        { id: 'a', label: 'Default', connected: true, usage: spent(AT) },
        { id: 'b', label: 'work', connected: true },
      ]),
    ).toBeNull();
  });

  it('says nothing when no account is connected — that is the sign-in banner', () => {
    expect(hostOutage([{ id: 'a', label: 'Default', connected: false }])).toBeNull();
    expect(hostOutage([])).toBeNull();
  });

  it('ignores a disconnected account when judging the connected ones', () => {
    const out = hostOutage(
      [
        { id: 'a', label: 'Default', connected: true, usage: spent(AT) },
        { id: 'gone', label: 'old', connected: false },
      ],
      AT - 1,
    );
    expect(out?.accounts.map((a) => a.label)).toEqual(['Default']);
  });

  it('has no soonest when nothing stated a reset, rather than inventing one', () => {
    const out = hostOutage([{ id: 'a', label: 'Default', connected: true, usage: spent() }]);
    expect(out?.accounts).toHaveLength(1);
    expect(out?.soonest).toBeUndefined();
  });

  it('picks the soonest from the accounts that DID state one', () => {
    const out = hostOutage(
      [
        { id: 'a', label: 'Default', connected: true, usage: spent() },
        { id: 'b', label: 'work', connected: true, usage: spent(AT + 60_000) },
      ],
      AT,
    );
    expect(out?.soonest?.label).toBe('work');
  });
});

describe('isBlocked', () => {
  it('is whether any pool is refusing work', () => {
    expect(isBlocked({ session: { status: 'rejected', utilization: 1 } })).toBe(true);
    expect(isBlocked({ session: { status: 'allowed', utilization: 0.2 } })).toBe(false);
  });
});

describe('formatAgo', () => {
  it('is the reading age alone, for beside a name', () => {
    expect(formatAgo(AT - 30_000, AT)).toBe('just now');
    expect(formatAgo(AT - 5 * 60_000, AT)).toBe('5 min ago');
    expect(formatAgo(AT - 3 * 3_600_000, AT)).toBe('3 h ago');
    expect(formatAgo(AT - 2 * 86_400_000, AT)).toBe('2 d ago');
    expect(formatAgo(undefined, AT)).toBeNull();
  });
});

describe('hostOutage soonest', () => {
  it('keeps the first account when it is back before the second', () => {
    const spent = (resetsAt: number) => ({
      session: { status: 'rejected' as const, utilization: 1, resetsAt },
    });
    const out = hostOutage(
      [
        { id: 'a', label: 'first', connected: true, usage: spent(AT + 60_000) },
        { id: 'b', label: 'second', connected: true, usage: spent(AT + 120_000) },
      ],
      AT,
    );
    expect(out?.soonest?.label).toBe('first');
  });
});
