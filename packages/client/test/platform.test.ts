import { describe, expect, it, vi } from 'vitest';
import { chats } from './memory.js';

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
      chats,
    };
    fresh.configureClient(adapter);
    expect(fresh.platform()).toBe(adapter);
  });

  it('runs what waits for the surface once it is configured, and at once after', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    const ran: string[] = [];
    fresh.whenConfigured(() => ran.push('waited'));
    expect(ran).toEqual([]);
    fresh.configureClient({
      storage: { getString: () => 'x', set: () => {}, remove: () => {} },
      serverUrl: (p: string) => p,
      chats,
    });
    fresh.whenConfigured(() => ran.push('after'));
    expect(ran).toEqual(['waited', 'after']);
  });
});
