// Which hosts are too short of memory to be handed more work, from the
// `host.health` report each sends with its heartbeat (spec/03 § Host health).

import { memoryCritical, type WireEvent } from '@patch/wire';

export interface HostHealthTrackerDeps {
  /** A host's memory went critical or recovered. */
  onCriticalChange?: (hostId: string) => void;
}

export class HostHealthTracker {
  private readonly criticalHosts = new Set<string>();

  constructor(private readonly deps: HostHealthTrackerDeps = {}) {}

  observe(event: WireEvent): void {
    if (event.type === 'host.offline') {
      this.criticalHosts.delete(event.hostId);
      return;
    }
    if (event.type !== 'host.health') return;
    const critical = memoryCritical(event);
    if (critical === this.critical(event.hostId)) return;
    if (critical) this.criticalHosts.add(event.hostId);
    else this.criticalHosts.delete(event.hostId);
    this.deps.onCriticalChange?.(event.hostId);
  }

  /** The host's last report says it is critically short of memory. */
  critical(hostId: string): boolean {
    return this.criticalHosts.has(hostId);
  }
}
