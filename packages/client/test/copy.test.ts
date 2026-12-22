import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDeviceCopies,
  configureClient,
  deviceCopy,
  hostNameOf,
  hostsCopy,
  restoreHostsFromCopy,
  usePresenceStore,
} from '../src/index.js';
import { memory, platformBase } from './memory.js';

beforeEach(() => {
  configureClient({ ...platformBase });
  clearDeviceCopies();
});

describe('a device copy', () => {
  it('is served from the device before the server has answered, and survives a restart', async () => {
    await deviceCopy('jobs', async () => ['a']).refresh();
    vi.resetModules();
    const launched = await import('../src/index.js');
    launched.configureClient({ ...platformBase });
    const copy = launched.deviceCopy('jobs', () => new Promise<string[]>(() => undefined));
    expect(copy.use.getState().value).toEqual(['a']);
  });

  it('keeps the last good value when a refresh is refused, and says so beside it', async () => {
    let answer: () => Promise<string[]> = async () => ['good'];
    const copy = deviceCopy('jobs', () => answer());
    await copy.refresh();
    answer = async () => Promise.reject(new Error('HTTP 500'));
    await copy.refresh();
    expect(copy.use.getState()).toMatchObject({
      value: ['good'],
      error: 'HTTP 500',
      refreshing: false,
    });
    answer = async () => [];
    await copy.refresh();
    expect(copy.use.getState()).toMatchObject({ value: [], error: null });
  });

  it('asks once for refreshes that overlap', async () => {
    const load = vi.fn(async () => 1);
    const copy = deviceCopy('n', load);
    await Promise.all([copy.refresh(), copy.refresh(), copy.refresh()]);
    expect(load).toHaveBeenCalledOnce();
  });

  it('reports a stored value it cannot read and drops it', () => {
    memory.set('copy/bad', '{nope');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(deviceCopy('bad', async () => 1).use.getState().value).toBeUndefined();
    expect(error).toHaveBeenCalled();
    expect(memory.has('copy/bad')).toBe(false);
  });
});

describe('host names on a cold start', () => {
  it('are restored from the device copy before the server greets', () => {
    hostsCopy().set([
      { hostId: 'h1', online: true, lastSeenAt: 1, accounts: [], registeredName: 'Studio' },
    ] as never);
    usePresenceStore.getState().setHosts([]);
    restoreHostsFromCopy();
    expect(hostNameOf(usePresenceStore.getState().hosts['h1'], 'h1')).toBe('Studio');
  });
});
