import { afterEach, describe, expect, it, vi } from 'vitest';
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

  // The desktop shell loads the app over plain http from a Tailscale address, an
  // insecure context where crypto.randomUUID does not exist. It threw before
  // React mounted and left a white window.
  describe('insecure context (no crypto.randomUUID)', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('still makes a v4 uuid', () => {
      vi.stubGlobal('crypto', {
        getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
      });
      const id = browserDeviceId(memory());
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });
  });
});
