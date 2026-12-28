import type { ConnectedSurface } from '../areas/connections.js';
import type { HostLink } from '../host-link.js';

/** Which files each connection has open, so a host is told those open on it anywhere (spec/02 § Open files). */
export class OpenFiles {
  private readonly byConn = new Map<ConnectedSurface, Map<string, readonly string[]>>();

  constructor(private readonly hostLink: Pick<HostLink, 'isOnline' | 'sendTo'>) {}

  /** `paths` replaces what `conn` had open on `hostId`. */
  set(conn: ConnectedSurface, hostId: string, paths: readonly string[]): void {
    const held = this.byConn.get(conn) ?? new Map<string, readonly string[]>();
    this.byConn.set(conn, held.set(hostId, paths));
    this.tell(hostId);
  }

  gone(conn: ConnectedSurface): void {
    const held = this.byConn.get(conn);
    if (!held) return;
    this.byConn.delete(conn);
    for (const hostId of held.keys()) this.tell(hostId);
  }

  /** A host forgets its list with its link. */
  hostReturned(hostId: string): void {
    if (this.openOn(hostId).length > 0) this.tell(hostId);
  }

  private openOn(hostId: string): string[] {
    return [...new Set([...this.byConn.values()].flatMap((held) => held.get(hostId) ?? []))];
  }

  private tell(hostId: string): void {
    if (!this.hostLink.isOnline(hostId)) return;
    const paths = this.openOn(hostId);
    this.hostLink.sendTo(hostId, 'server', { type: 'patch.host_files.open', hostId, paths });
  }
}
