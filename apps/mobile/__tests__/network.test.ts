// The phone's internet fact, from the OS (spec/12 § Offline).

import { describe, it, expect } from 'vitest';
import { usePresenceStore } from '@patch/client';
import { hasInternet, watchInternet } from '../src/lib/network';
import { __setNetworkState } from './stubs/expo-network';

describe('hasInternet', () => {
  it('is the OS saying connected and not known to lack internet', () => {
    expect(hasInternet({ isConnected: true, isInternetReachable: true } as never)).toBe(true);
    expect(hasInternet({ isConnected: true, isInternetReachable: undefined } as never)).toBe(true);
    expect(hasInternet({ isConnected: true, isInternetReachable: false } as never)).toBe(false);
    expect(hasInternet({ isConnected: false, isInternetReachable: true } as never)).toBe(false);
  });
});

describe('watchInternet', () => {
  it('keeps the presence store as the OS reports, now and as it changes', async () => {
    __setNetworkState({ isConnected: false });
    watchInternet();
    await Promise.resolve();
    expect(usePresenceStore.getState().hasInternet).toBe(false);
    __setNetworkState({ isConnected: true });
    expect(usePresenceStore.getState().hasInternet).toBe(true);
  });
});
