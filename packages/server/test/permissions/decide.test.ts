import { describe, expect, it } from 'vitest';
import { ACCESS_SETTINGS } from '@patch/wire/access';
import { decide, decideAll, type Facts } from '../../src/permissions/decide.js';

const bools = [false, true];
const every: Facts[] = ACCESS_SETTINGS.flatMap((setting) =>
  bools.flatMap((own) =>
    bools.flatMap((restricted) =>
      bools.flatMap((every) => bools.map((level) => ({ setting, own, restricted, every, level }))),
    ),
  ),
);

describe('decide', () => {
  it('always lets a chat do its own work, whatever is set', () => {
    for (const f of every.filter((f) => f.own)) expect(decide(f)).toBe('allow');
  });

  it('refuses everything else when Off, a level given to the chat included', () => {
    for (const f of every.filter((f) => !f.own && f.setting === 'off')) {
      expect(decide(f)).toBe('off');
    }
  });

  it('asks for what asks every time, and for work outside content started that no level was given for', () => {
    for (const f of every.filter(
      (f) => !f.own && f.setting !== 'off' && (f.every || (f.restricted && !f.level)),
    )) {
      expect(decide(f)).toBe('ask');
    }
  });

  it('otherwise allows under Allow or a level, and asks under Ask', () => {
    const rest = every.filter((f) => !f.own && f.setting !== 'off' && !f.every && !f.restricted);
    for (const f of rest)
      expect(decide(f)).toBe(f.setting === 'allow' || f.level ? 'allow' : 'ask');
  });

  it('answers a request that needs several things as its strictest part', () => {
    const base = { own: false, restricted: false, every: false, level: false };
    const allow: Facts = { ...base, setting: 'allow' };
    const ask: Facts = { ...base, setting: 'ask' };
    const off: Facts = { ...base, setting: 'off' };
    expect(decideAll([allow, allow])).toBe('allow');
    expect(decideAll([allow, ask])).toBe('ask');
    expect(decideAll([ask, off, allow])).toBe('off');
  });
});
