import { afterEach, describe, expect, it } from 'vitest';
import { usePresenceStore } from '@patch/client';
import { watchInternet } from '../lib/network.js';

const setOnline = (on: boolean): void => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => on });
};

describe('watchInternet', () => {
  afterEach(() => setOnline(true));

  it('follows the browser going offline and back', () => {
    setOnline(true);
    watchInternet();
    expect(usePresenceStore.getState().hasInternet).toBe(true);
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    expect(usePresenceStore.getState().hasInternet).toBe(false);
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    expect(usePresenceStore.getState().hasInternet).toBe(true);
  });
});
