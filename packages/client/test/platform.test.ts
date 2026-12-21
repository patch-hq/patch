import { describe, expect, it, vi } from 'vitest';
import { platformBase } from './memory.js';

describe('platform', () => {
  it('refuses use before the surface has configured it', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    expect(() => fresh.platform()).toThrow('before configureClient()');
  });

  it('serves the adapter it was given', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    const adapter = platformBase;
    fresh.configureClient(adapter);
    expect(fresh.platform()).toBe(adapter);
  });

  it('runs what waits for the surface once it is configured, and at once after', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    const ran: string[] = [];
    fresh.whenConfigured(() => ran.push('waited'));
    expect(ran).toEqual([]);
    fresh.configureClient(platformBase);
    fresh.whenConfigured(() => ran.push('after'));
    expect(ran).toEqual(['waited', 'after']);
  });

  it('fails loudly when a surface that never supplied delivery sends, and serves it once given', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    fresh.configureClient({ ...platformBase, delivery: undefined });
    expect(() => fresh.deliveryPlatform()).toThrow(/no delivery platform/);
    fresh.configureDelivery(platformBase.delivery!);
    expect(fresh.deliveryPlatform()).toBe(platformBase.delivery);
  });

  it('says which part a surface left out for drafts', async () => {
    vi.resetModules();
    const fresh = await import('../src/platform.js');
    fresh.configureClient({ ...platformBase, drafts: undefined });
    expect(() => fresh.draftsPlatform()).toThrow(/no drafts platform/);
    fresh.configureDrafts(platformBase.drafts!);
    expect(fresh.draftsPlatform()).toBe(platformBase.drafts);
  });
});
