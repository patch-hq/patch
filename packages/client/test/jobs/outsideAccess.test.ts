import { describe, expect, it } from 'vitest';
import { outsideAccessLabel } from '../../src/jobs/outsideAccess.js';

describe('outsideAccessLabel', () => {
  it('names each standing', () => {
    expect(outsideAccessLabel(undefined)).toBe('Restricted');
    expect(outsideAccessLabel('granted')).toBe('Full access');
    expect(outsideAccessLabel('upgrade')).toBe('Full access, kept at upgrade');
  });
});
