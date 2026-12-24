import { afterEach, describe, expect, it, vi } from 'vitest';
import { networkChanged, usePresenceStore } from '@patch/client';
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

  it('says the route may have changed on a network change, and on the desktop waking, not on going offline', () => {
    const changed = vi.fn();
    const off = networkChanged.subscribe(changed);
    const connection = new EventTarget();
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection });
    let awake: () => void = () => undefined;
    Object.defineProperty(window, 'patch', {
      configurable: true,
      value: { onSystemAwayChange: (cb: () => void) => void (awake = cb) },
    });
    setOnline(true);
    watchInternet();
    changed.mockClear();
    connection.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledTimes(1);
    awake();
    expect(changed).toHaveBeenCalledTimes(2);
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    expect(changed).toHaveBeenCalledTimes(2);
    off();
    Reflect.deleteProperty(navigator, 'connection');
    Reflect.deleteProperty(window, 'patch');
  });
});
