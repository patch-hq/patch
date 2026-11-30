import { describe, expect, it, vi } from 'vitest';
import { RELOAD_GUARD_MS, reloadForCurrentBundle } from '../lib/clientTooOld.js';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

describe('reloadForCurrentBundle', () => {
  it('reloads the first time', () => {
    const reload = vi.fn();
    expect(reloadForCurrentBundle(1000, memory(), reload)).toBe('reloading');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload again inside the guard window (no reload loop)', () => {
    const reload = vi.fn();
    const storage = memory();
    reloadForCurrentBundle(1000, storage, reload);
    expect(reloadForCurrentBundle(1000 + 5000, storage, reload)).toBe('loop-guard');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads again once the window has passed', () => {
    const reload = vi.fn();
    const storage = memory();
    reloadForCurrentBundle(1000, storage, reload);
    expect(reloadForCurrentBundle(1000 + RELOAD_GUARD_MS, storage, reload)).toBe('reloading');
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
