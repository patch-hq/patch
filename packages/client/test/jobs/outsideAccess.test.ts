import { describe, expect, it } from 'vitest';
import { outsideAccessLabel } from '../../src/jobs/outsideAccess.js';

describe('outsideAccessLabel', () => {
  it('names the two standings, and says nothing of how long one is kept', () => {
    expect(outsideAccessLabel(undefined)).toBe('Always ask');
    expect(outsideAccessLabel('granted')).toBe('Use my settings');
    expect(outsideAccessLabel('upgrade')).toBe('Use my settings');
  });
});
