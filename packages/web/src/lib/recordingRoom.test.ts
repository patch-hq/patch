import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_FREE_BYTES, roomToRecord } from './recordingRoom.js';

const estimate = (quota: number, usage: number): void => {
  vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota, usage }) } });
};
afterEach(() => vi.unstubAllGlobals());

describe('room to record in the browser', () => {
  it('is false under the minimum and true at it', async () => {
    estimate(1000 * 1024 * 1024, 1000 * 1024 * 1024 - MIN_FREE_BYTES + 1);
    expect(await roomToRecord()).toBe(false);
    estimate(1000 * 1024 * 1024, 1000 * 1024 * 1024 - MIN_FREE_BYTES);
    expect(await roomToRecord()).toBe(true);
  });

  it('is true when the browser cannot say', async () => {
    vi.stubGlobal('navigator', {});
    expect(await roomToRecord()).toBe(true);
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({}) } });
    expect(await roomToRecord()).toBe(true);
  });
});
