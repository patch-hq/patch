import { describe, expect, it } from 'vitest';
import { continuationChange } from '../src/index.js';

const name = (h: string): string => h.toUpperCase();

describe('continuationChange', () => {
  it('names the hosts for a move, ahead of any model change', () => {
    expect(continuationChange({ hostId: 'a', model: 'm' }, { hostId: 'b', model: 'n' }, name)).toBe(
      'A → B',
    );
  });

  it('names the models for a provider switch', () => {
    expect(
      continuationChange(
        { hostId: 'a', model: 'claude-opus-5-5' },
        { hostId: 'a', model: 'claude-sonnet-5-5' },
        name,
      ),
    ).toBe('Opus 5.5 → Sonnet 5.5');
  });

  it('says nothing about a move while a host has no name', () => {
    expect(
      continuationChange({ hostId: 'a', model: 'm' }, { hostId: 'b', model: 'n' }, (h) =>
        h === 'a' ? 'A' : null,
      ),
    ).toBeNull();
  });

  it('says nothing when nothing changed or a side is unknown', () => {
    expect(continuationChange({ hostId: 'a', model: 'm' }, { hostId: 'a', model: 'm' }, name)).toBe(
      null,
    );
    expect(
      continuationChange({ hostId: 'a', model: null }, { hostId: 'a', model: 'm' }, name),
    ).toBe(null);
    expect(continuationChange(undefined, { hostId: 'a', model: 'm' }, name)).toBe(null);
    expect(continuationChange({ hostId: 'a', model: 'm' }, undefined, name)).toBe(null);
  });
});
