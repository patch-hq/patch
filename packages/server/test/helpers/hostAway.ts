// What HostAway tells a registry: the host is away as `kind` (or back, with null).
import type { ChatRegistry } from '../../src/chat-registry.js';

export function markAway(reg: ChatRegistry, hostId: string, kind: 'restarting' | 'offline' | null) {
  reg.setHostAway((h) => (kind !== null && h === hostId ? { kind, since: 1, hostName: h } : null));
  return reg.hostAwayChanged(hostId);
}
