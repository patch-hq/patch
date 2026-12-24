import { hostNameOf, type HostPresence } from '@patch/client';
// How a host is named and ordered wherever Settings lists hosts.

/** A host's name, or null until the hosts list names it. */
export function hostLabel(h: HostPresence): string | null {
  return hostNameOf(h);
}

/** ` on <name>` for a sentence about something happening on `h`; nothing while the hosts list has not named it. */
export function onHost(h: HostPresence): string {
  const name = hostLabel(h);
  return name === null ? '' : ` on ${name}`;
}

/** Hosts by name, id as the tiebreak so the order is stable. */
export function sortHosts(hosts: HostPresence[]): HostPresence[] {
  return [...hosts].sort(
    (a, b) =>
      (hostLabel(a) ?? '').localeCompare(hostLabel(b) ?? '') || a.hostId.localeCompare(b.hostId),
  );
}
