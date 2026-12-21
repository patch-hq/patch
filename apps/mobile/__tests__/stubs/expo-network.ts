// expo-network stand-in for unit tests: the OS's network state, which a test sets.

let state = { isConnected: true, isInternetReachable: true };

export async function getNetworkStateAsync(): Promise<typeof state> {
  return state;
}

export type NetworkState = typeof state;

const listeners = new Set<(net: typeof state) => void>();

export function addNetworkStateListener(listener: (net: typeof state) => void): { remove(): void } {
  listeners.add(listener);
  return { remove: () => void listeners.delete(listener) };
}

export function __setNetworkState(next: Partial<typeof state>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener(state);
}
