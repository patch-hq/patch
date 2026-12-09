import { describe, expect, it, vi } from 'vitest';
import { browserDeviceId } from '../lib/deviceId.js';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

describe('browserDeviceId', () => {
  it('makes one id and keeps it', () => {
    const store = memory();
    const first = browserDeviceId(store);
    expect(first).not.toBe('');
    expect(browserDeviceId(store)).toBe(first);
  });

  it('gives a different browser a different id', () => {
    expect(browserDeviceId(memory())).not.toBe(browserDeviceId(memory()));
  });

  it('works where crypto.randomUUID is unavailable (plain HTTP)', () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    try {
      expect(browserDeviceId(memory())).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
