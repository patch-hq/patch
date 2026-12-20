import { describe, expect, it, vi } from 'vitest';

describe('platform', () => {
  it('refuses use before the surface has configured it', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    expect(() => fresh.platform()).toThrow('before configureClient()');
  });

  it('serves the adapter it was given', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    const adapter = {
      storage: { getString: () => 'x', set: () => {}, remove: () => {} },
      serverUrl: (p: string) => p,
    };
    fresh.configureClient(adapter);
    expect(fresh.platform()).toBe(adapter);
  });
});
