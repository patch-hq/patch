import { describe, expect, it, vi } from 'vitest';

const rn = vi.hoisted(() => ({ OS: 'android', modules: {} as Record<string, unknown> }));
vi.mock('react-native', () => ({
  NativeModules: rn.modules,
  Platform: rn,
}));

import { requireNative } from '../src/lib/nativeModule';

describe('requireNative', () => {
  it('returns the registered module', () => {
    const mod = {};
    rn.modules['PatchThing'] = mod;
    expect(requireNative('PatchThing')).toBe(mod);
  });

  it('throws when the module is not registered', () => {
    expect(() => requireNative('PatchMissing')).toThrow('PatchMissing native module missing');
  });

  it('throws off Android', () => {
    rn.OS = 'ios';
    expect(() => requireNative('PatchThing')).toThrow('PatchThing is Android only');
    rn.OS = 'android';
  });
});
