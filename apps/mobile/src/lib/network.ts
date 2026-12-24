// Whether the phone has a network at all, as the OS says: the one internet fact the app reads.

import * as Network from 'expo-network';
import { usePresenceStore } from '@patch/client';

export const hasInternet = (net: Network.NetworkState): boolean =>
  net.isConnected === true && net.isInternetReachable !== false;

/** Keeps the presence store's `hasInternet` as the OS reports it; the first reading is a state, not a change in the network. */
export function watchInternet(): void {
  const { setHasInternet } = usePresenceStore.getState();
  void Network.getNetworkStateAsync().then((net) =>
    usePresenceStore.setState({ hasInternet: hasInternet(net) }),
  );
  Network.addNetworkStateListener((net) => setHasInternet(hasInternet(net)));
}
