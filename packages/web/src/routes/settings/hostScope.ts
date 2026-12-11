// How a host is named and ordered wherever Settings lists hosts.

import type { HostPresence } from '../../stores/presenceStore.js';

/** A host's name, or its id until it has reported one — never an invented name. */
export function hostLabel(h: HostPresence): string {
  return h.host?.hostName ?? h.registeredName ?? h.hostId;
}

/** Hosts by name, id as the tiebreak so the order is stable. */
export function sortHosts(hosts: HostPresence[]): HostPresence[] {
  return [...hosts].sort(
    (a, b) => hostLabel(a).localeCompare(hostLabel(b)) || a.hostId.localeCompare(b.hostId),
  );
}
