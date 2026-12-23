// The reachability chain: this phone → the Patch server → each host. A node is answering, not answering
// (with the reason it gave), or cannot be checked from here because a link before it is broken, in which
// case it shows when it was last seen. A phone with no internet has no diagnosis at all: the one Offline
// line is the whole story and nothing is probed.

import { hostNameOf, usePresenceStore, type HostPresence } from '../stores/presenceStore.js';

export type NodeState =
  | { kind: 'reachable'; detail?: string }
  | { kind: 'notAnswering'; reason: string; fix?: string }
  | { kind: 'cantCheck'; lastSeenAt: number | null };

export interface ReachNode {
  id: string;
  /** Null for a host the hosts list has not named. */
  label: string | null;
  state: NodeState;
}

export type Reachability =
  /** The phone has no internet: nothing was probed, and there is nothing to diagnose. */
  { kind: 'offline' } | { kind: 'chain'; phone: ReachNode; server: ReachNode; hosts: ReachNode[] };

export type ServerProbe =
  | { ok: true; detail?: string }
  | { ok: false; reason: string; fix?: string };

/** What a surface can measure; the chain logic is the same everywhere. */
export interface ReachProbes {
  /** Whether the device has a network at all (the OS's answer, not a request to the server). */
  hasInternet(): boolean;
  /** Asks the server for its health; the status or error it gave is the reason. */
  probeServer(): Promise<ServerProbe>;
}

const PROXY_DOWN = new Set([502, 503, 504]);

const FAILURES: ReadonlyArray<readonly [RegExp, string, string]> = [
  [
    /unknownhost|unable to resolve host|enotfound|eai_again|could not be found|dns/i,
    'the server’s address could not be looked up (DNS)',
    'Check the server address in settings.',
  ],
  [
    /econnrefused|connection refused/i,
    'the server refused the connection',
    'Check the server is running.',
  ],
  [
    /timeout|timed out|etimedout|aborted/i,
    'the server did not answer in time',
    'Check the server is running and reachable.',
  ],
  [
    /\bssl\b|tls|handshake|certificate/i,
    'a secure connection to the server could not be made (TLS)',
    'Check the server’s certificate.',
  ],
];

/** Why a server probe got an HTTP answer that is not a healthy one, in plain words. */
export function probeStatusFailure(status: number): Extract<ServerProbe, { ok: false }> {
  return PROXY_DOWN.has(status)
    ? {
        ok: false,
        reason: `the proxy in front of Patch says the server is down (HTTP ${status})`,
        fix: 'The server may be restarting; try again shortly.',
      }
    : { ok: false, reason: `the server answered HTTP ${status}` };
}

/** Why a server probe got no HTTP answer at all, in plain words. */
export function probeErrorFailure(e: unknown): Extract<ServerProbe, { ok: false }> {
  const [name, message] = e instanceof Error ? [e.name, e.message] : ['', String(e)];
  const hit = FAILURES.find(([pattern]) => pattern.test(`${name} ${message}`));
  return hit
    ? { ok: false, reason: hit[1], fix: hit[2] }
    : { ok: false, reason: message, fix: 'Check the server is running.' };
}

function hostNode(id: string, host: HostPresence, serverUp: boolean): ReachNode {
  const label = hostNameOf(host);
  if (!serverUp) return { id, label, state: { kind: 'cantCheck', lastSeenAt: host.lastSeenAt } };
  if (host.online) return { id, label, state: { kind: 'reachable' } };
  return {
    id,
    label,
    state: {
      kind: 'notAnswering',
      reason: host.offlineReason ?? 'the server reports it is not connected',
      fix: 'Open Patch on the computer that runs this host.',
    },
  };
}

export async function diagnoseReachability(probes: ReachProbes): Promise<Reachability> {
  if (!probes.hasInternet()) return { kind: 'offline' };
  const phone: ReachNode = { id: 'phone', label: 'This phone', state: { kind: 'reachable' } };
  const probe = await probes.probeServer();
  const server: ReachNode = {
    id: 'server',
    label: 'Patch server',
    state: probe.ok
      ? { kind: 'reachable', ...(probe.detail !== undefined ? { detail: probe.detail } : {}) }
      : {
          kind: 'notAnswering',
          reason: probe.reason,
          ...(probe.fix !== undefined ? { fix: probe.fix } : {}),
        },
  };
  const hosts = Object.entries(usePresenceStore.getState().hosts).map(([id, host]) =>
    hostNode(id, host, probe.ok),
  );
  return { kind: 'chain', phone, server, hosts };
}
