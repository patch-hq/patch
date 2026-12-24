import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkSuspect, networkChanged, usePresenceStore } from '@patch/client';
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

  it('says the route changed when the kind of network does, not when a report repeats it, nor on going offline', () => {
    const changed = vi.fn();
    const off = networkChanged.subscribe(changed);
    const connection = Object.assign(new EventTarget(), { type: 'wifi' });
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection });
    setOnline(true);
    watchInternet();
    changed.mockClear();
    connection.dispatchEvent(new Event('change'));
    window.dispatchEvent(new Event('online'));
    expect(changed).not.toHaveBeenCalled();
    connection.type = 'cellular';
    connection.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledTimes(1);
    setOnline(false);
    window.dispatchEvent(new Event('offline'));
    expect(changed).toHaveBeenCalledTimes(1);
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    expect(changed).toHaveBeenCalledTimes(2);
    off();
    Reflect.deleteProperty(navigator, 'connection');
  });

  it('the desktop waking only doubts the link', () => {
    const changed = vi.fn();
    const doubted = vi.fn();
    const off = networkChanged.subscribe(changed);
    const offDoubt = linkSuspect.subscribe(doubted);
    let awake: () => void = () => undefined;
    Object.defineProperty(window, 'patch', {
      configurable: true,
      value: { onSystemAwayChange: (cb: () => void) => void (awake = cb) },
    });
    watchInternet();
    changed.mockClear();
    awake();
    expect(doubted).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    off();
    offDoubt();
    Reflect.deleteProperty(window, 'patch');
  });
});
