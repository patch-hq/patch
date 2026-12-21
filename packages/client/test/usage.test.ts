import { describe, expect, it } from 'vitest';
import { formatTokens, formatUntil, formatUtilization, summariseContext } from '../src/index.js';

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
