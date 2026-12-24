// The account a recording belongs to is the one in the credential the phone holds, so a phone paired before
// the account id was stored separately still has one at launch.

import { describe, it, expect, vi } from 'vitest';
import { clearCredential, loadAccountId, saveCredential } from '../src/lib/credential';

const jwt = (claims: object): string =>
  ['h', btoa(JSON.stringify(claims)).replace(/=+$/, ''), 's'].join('.');

describe('the account of a recording', () => {
  it('comes from the credential, with no separately stored account id', async () => {
    const { recordings } =
      await vi.importActual<typeof import('../src/lib/recordings')>('../src/lib/recordings');
    saveCredential(jwt({ sub: 'acct-old', surface_id: 's1' }));
    expect(loadAccountId()).toBeNull();
    expect(recordings.accountId()).toBe('acct-old');
    clearCredential();
    expect(() => recordings.accountId()).toThrow('no usable credential');
  });
});
