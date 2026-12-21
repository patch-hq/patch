import { describe, expect, it } from 'vitest';
import { buildGroupOptions } from '../../src/jobs/draft.js';

describe('buildGroupOptions', () => {
  it('returns every distinct non-empty group, alphabetical, deduped', () => {
    expect(
      buildGroupOptions([
        { group: 'Home' },
        { group: 'Finance' },
        { group: '' },
        { group: undefined },
        { group: 'Home' },
      ]),
    ).toEqual(['Finance', 'Home']);
  });

  it('is empty when no job carries a group', () => {
    expect(buildGroupOptions([{ group: '' }, {}])).toEqual([]);
  });
});
