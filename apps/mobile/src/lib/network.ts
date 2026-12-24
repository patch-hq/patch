// Whether the phone has a network at all, as the OS says: the one internet fact the app reads.

import * as Network from 'expo-network';
import { usePresenceStore } from '@patch/client';

export const hasInternet = (net: Network.NetworkState): boolean =>
  net.isConnected === true && net.isInternetReachable !== false;

/** Keeps the presence store's `hasInternet` as the OS reports it, with the kind of network, so that a change of route redials. */
export function watchInternet(): void {
  const report = (net: Network.NetworkState): void =>
    usePresenceStore.getState().setHasInternet(hasInternet(net), net.type);
  void Network.getNetworkStateAsync().then(report);
  Network.addNetworkStateListener(report);
}
