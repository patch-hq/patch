import { describe, expect, it } from 'vitest';
import { MANAGER_TOOLS_RULE } from '../src/audio/managerVoice.js';

describe('manager voice prompt', () => {
  it('does not treat a misheard reply as approval for an outward action', () => {
    expect(MANAGER_TOOLS_RULE).toContain('mishears');
    expect(MANAGER_TOOLS_RULE).toContain('is not a yes');
    expect(MANAGER_TOOLS_RULE).toContain('ask them to confirm first');
  });
});
