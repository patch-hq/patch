import { describe, expect, it } from 'vitest';
import { WireEvent } from '@patch/wire';
import { createMobileConnection } from '../src/connection';
import { ignoredByPhone } from '../src/connection/ignored';

const allTypes = WireEvent.options.map((option) => option.shape.type.value as string);

describe('who owns each wire event on the phone', () => {
  it('every wire event type has an owner or an ignore entry with a reason', () => {
    expect(createMobileConnection().unclaimed(allTypes)).toEqual([]);
  });

  it('every ignore entry says why, in a sentence', () => {
    for (const [type, reason] of Object.entries(ignoredByPhone))
      expect(reason.trim().split(/\s+/).length, type).toBeGreaterThan(2);
  });
});
