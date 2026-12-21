import { describe, expect, it } from 'vitest';
import { WireEvent } from '@patch/wire';
import { createWebConnection } from '../connection/index.js';
import { ignoredByWeb } from '../connection/ignored.js';

const allTypes = WireEvent.options.map((option) => option.shape.type.value as string);

describe('who owns each wire event on the web surface', () => {
  it('every wire event type has an owner or an ignore entry with a reason', () => {
    expect(createWebConnection().unclaimed(allTypes)).toEqual([]);
  });

  it('every ignore entry says why, in a sentence', () => {
    for (const [type, reason] of Object.entries(ignoredByWeb))
      expect(reason.trim().split(/\s+/).length, type).toBeGreaterThan(2);
  });
});
