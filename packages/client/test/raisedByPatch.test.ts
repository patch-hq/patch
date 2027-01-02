import { describe, expect, it } from 'vitest';
import { raisedByPatch } from '../src/permissions/openRequest.js';

describe('raisedByPatch', () => {
  it('is a request Patch raised itself, which only the Patch app answers', () => {
    const access = {
      request: 'folder.trust',
      group: 'files',
      title: 'Trust a folder',
      details: [],
    };
    expect(raisedByPatch({ access } as never)).toBe(true);
    expect(raisedByPatch({ sensitive: { title: 'x', details: [] } } as never)).toBe(true);
  });
  it('is not the host’s own tool or the agent’s question', () => {
    expect(raisedByPatch({})).toBe(false);
  });
});
