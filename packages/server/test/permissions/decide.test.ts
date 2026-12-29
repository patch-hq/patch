import { describe, expect, it } from 'vitest';
import { SENSITIVE_ACTIONS_MODES } from '@patch/wire';
import { decide, decideAll, type Facts } from '../../src/permissions/decide.js';

const bools = [false, true];
const every: Facts[] = SENSITIVE_ACTIONS_MODES.flatMap((mode) =>
  bools.flatMap((everyTime) =>
    bools.flatMap((restricted) =>
      bools.flatMap((allowed) =>
        bools.map((inLineage) => ({ mode, everyTime, restricted, allowed, inLineage })),
      ),
    ),
  ),
);

describe('decide', () => {
  it('always lets a chat reach its own lineage', () => {
    for (const f of every.filter((f) => f.inLineage)) expect(decide(f)).toBe('allow');
  });

  it('refuses everything else when Off, an always-allowed chat included', () => {
    for (const f of every.filter((f) => !f.inLineage && f.mode === 'off')) {
      expect(decide(f)).toBe('off');
    }
  });

  it('asks for what asks every time, and for work outside content started, whatever was always allowed', () => {
    const held = every.filter(
      (f) => !f.inLineage && f.mode !== 'off' && (f.everyTime || f.restricted),
    );
    expect(held).toHaveLength(12);
    for (const f of held) expect(decide(f)).toBe('ask');
  });

  it.each([
    ['ask', false, 'ask'],
    ['ask', true, 'allow'],
    ['always', false, 'allow'],
    ['always', true, 'allow'],
  ] as const)('an ordinary action under %s, chat allowed %s: %s', (mode, allowed, verdict) => {
    expect(decide({ mode, allowed, everyTime: false, restricted: false, inLineage: false })).toBe(
      verdict,
    );
  });

  it('answers a request as its strictest part', () => {
    const part = (over: Partial<Facts>): Facts => ({
      mode: 'ask',
      everyTime: false,
      restricted: false,
      allowed: false,
      inLineage: false,
      ...over,
    });
    expect(decideAll([part({ allowed: true }), part({})])).toBe('ask');
    expect(decideAll([part({ inLineage: true }), part({ mode: 'off' })])).toBe('off');
    expect(decideAll([part({ allowed: true }), part({ inLineage: true })])).toBe('allow');
  });
});
