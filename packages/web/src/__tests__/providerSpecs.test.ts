// The welcome step and Hosts walk the providers that have accounts (decision
// 16): each one's accounts come from the wire table, so nothing on those pages
// picks a provider out by name.

import { describe, it, expect } from 'vitest';
import { ACCOUNT_PROVIDERS } from '@patch/wire';
import { PROVIDERS } from '../routes/settings/providers.js';

describe('Provider entries the welcome step and Hosts draw', () => {
  it('there is one for every provider with accounts, in the table’s order', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(ACCOUNT_PROVIDERS.map((p) => p.backendId));
  });

  it('each reads its accounts from its accountsKey', () => {
    const secrets = Object.fromEntries(
      ACCOUNT_PROVIDERS.map((p) => [
        p.accountsKey,
        [{ id: p.accountsKey, label: 'x', connected: true }],
      ]),
    ) as never;
    for (const [i, p] of PROVIDERS.entries()) {
      expect(p.rows(secrets).map((r) => r.id)).toEqual([ACCOUNT_PROVIDERS[i]!.accountsKey]);
      expect(p.rows({} as never)).toEqual([]);
    }
  });

  it('each draws its own welcome card', () => {
    const testIds = PROVIDERS.map((p) => p.welcome.testId);
    expect(new Set(testIds).size).toBe(testIds.length);
    for (const p of PROVIDERS) expect(typeof p.welcome.Controls).toBe('function');
  });
});
