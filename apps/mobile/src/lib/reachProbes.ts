// What the phone can measure for the reachability chain (Settings → Connection). These go straight to
// `fetch`, not through the request layer: that layer holds a request with no answer until the link
// returns, and a probe is the question of whether anything answers now.

import * as Network from 'expo-network';
import { diagnoseReachability, type Reachability, type ServerProbe } from '@patch/client';
import { apiUrl } from '../config';

const PROBE_MS = 8000;

const within = (url: string): Promise<Response> =>
  fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });

async function probeServer(): Promise<ServerProbe> {
  try {
    const res = await within(apiUrl('/api/healthz'));
    if (!res.ok) return { ok: false, reason: `answered HTTP ${res.status}` };
    const { version } = (await res.json()) as { version?: string };
    return { ok: true, ...(version ? { detail: `Version ${version}` } : {}) };
  } catch (e) {
    return { ok: false, reason: (e as Error).message, fix: 'Check the server is running.' };
  }
}

/** The chain as it stands. Whether the phone has a network is the OS's answer, not a request to anyone. */
export async function diagnosePhone(): Promise<Reachability> {
  const net = await Network.getNetworkStateAsync();
  const internet = net.isConnected === true && net.isInternetReachable !== false;
  return diagnoseReachability({ hasInternet: () => internet, probeServer });
}
