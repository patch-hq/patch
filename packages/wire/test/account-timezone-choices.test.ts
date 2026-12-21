import { describe, expect, it } from 'vitest';
import { assertValidTimeZone, timeZoneChoices } from '../src/index.js';
import { TIME_ZONES } from '../src/time-zones.js';

describe('timeZoneChoices', () => {
  it('does not need Intl.supportedValuesOf, which Hermes (the phone) does not have', () => {
    const intl = Intl as unknown as { supportedValuesOf?: unknown };
    const real = intl.supportedValuesOf;
    delete intl.supportedValuesOf;
    try {
      const zones = timeZoneChoices('Europe/London');
      expect(zones).toContain('Europe/London');
      expect(zones.length).toBe(TIME_ZONES.length);
    } finally {
      intl.supportedValuesOf = real;
    }
  });

  it('adds the current zone when it is not listed, and leaves an unset one out', () => {
    expect(timeZoneChoices('')).toEqual([...TIME_ZONES]);
    expect(timeZoneChoices('Etc/Custom')).toContain('Etc/Custom');
  });

  it('lists only zones this runtime accepts', () => {
    for (const zone of TIME_ZONES) expect(() => assertValidTimeZone(zone), zone).not.toThrow();
  });
});
