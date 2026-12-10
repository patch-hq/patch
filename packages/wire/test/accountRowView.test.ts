import { describe, it, expect } from 'vitest';
import { accountStateLine, barTone, visibleWindows } from '../src/index.js';

const at = (t: number): string => `t${t}`;

describe('accountStateLine', () => {
  it('says nothing for an account that can run', () => {
    expect(accountStateLine(undefined, at)).toBeNull();
    expect(accountStateLine({ state: 'ready' }, at)).toBeNull();
    expect(accountStateLine({ state: 'near_limit' }, at)).toBeNull();
  });
  it('says why an account cannot', () => {
    expect(accountStateLine({ state: 'limited', until: 5 }, at)).toBe('Limited until t5');
    expect(accountStateLine({ state: 'signed_out' }, at)).toBe('Signed out');
  });
});

describe('visibleWindows', () => {
  const all = ['session', 'week', 'overage'] as const;
  it('always draws the 5-hour window, even before it is read', () => {
    expect(visibleWindows({}, all).map((w) => w.scope)).toEqual(['session']);
  });
  it('draws extra usage only when it is on', () => {
    const off = { overage: { status: 'rejected' as const, utilization: 0 } };
    const on = { overage: { status: 'allowed' as const, utilization: 0.2 } };
    expect(visibleWindows(off, all).map((w) => w.scope)).toEqual(['session']);
    expect(visibleWindows(on, all).map((w) => w.scope)).toEqual(['session', 'overage']);
  });
  it('leaves out a window the provider does not report', () => {
    const usage = { week: { status: 'allowed' as const, utilization: 0.1 } };
    expect(visibleWindows(usage, ['week']).map((w) => w.scope)).toEqual(['week']);
  });
});

describe('barTone', () => {
  it('is the warning colour at 100% and when a window refuses work', () => {
    expect(barTone('week', { status: 'allowed', utilization: 0.2 })).toBe('ok');
    expect(barTone('week', { status: 'allowed', utilization: 0.85 })).toBe('warn');
    expect(barTone('week', { status: 'allowed', utilization: 1 })).toBe('warn');
    expect(barTone('week', { status: 'rejected', utilization: 1 })).toBe('blocked');
  });
});
