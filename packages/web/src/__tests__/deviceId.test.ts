import { describe, expect, it } from 'vitest';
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
});
