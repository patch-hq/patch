// expo-network stand-in for unit tests: the OS's network state, which a test sets.

let state = { isConnected: true, isInternetReachable: true };

export async function getNetworkStateAsync(): Promise<typeof state> {
  return state;
}

export function __setNetworkState(next: Partial<typeof state>): void {
  state = { ...state, ...next };
}
