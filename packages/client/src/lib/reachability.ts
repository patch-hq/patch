// The reachability chain: this phone → the Patch server → each host. A node is answering, not answering
// (with the reason it gave), or cannot be checked from here because a link before it is broken, in which
// case it shows when it was last seen. A phone with no internet has no diagnosis at all: the one Offline
// line is the whole story and nothing is probed.

import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';

export type NodeState =
  | { kind: 'reachable'; detail?: string }
  | { kind: 'notAnswering'; reason: string; fix?: string }
  | { kind: 'cantCheck'; lastSeenAt: number | null };

export interface ReachNode {
  id: string;
  label: string;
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

function hostNode(id: string, host: HostPresence, serverUp: boolean): ReachNode {
  const label = host.host?.hostName ?? host.registeredName ?? id;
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
