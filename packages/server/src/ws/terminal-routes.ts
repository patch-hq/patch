import type { SurfaceConnections } from '../areas/connections.js';

export interface TerminalRoutesDeps {
  connections: Pick<SurfaceConnections, 'sendToSurface'>;
  /** How long an offline host may take to come back before its terminals are reported lost. */
  lossWindowMs?: number;
}

const DEFAULT_LOSS_WINDOW_MS = 120_000;

/**
 * Which host each live terminal session and host search runs on. Only the
 * opening frame names a host; every later frame names just the session or
 * search id, so routing is by this table and an id it never saw is refused
 * rather than guessed at.
 */
export class TerminalRoutes {
  private readonly sessionHost = new Map<string, string>();
  private readonly sessionSurface = new Map<string, string>();
  private readonly searchHost = new Map<string, string>();
  private readonly lossTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: TerminalRoutesDeps) {}

  openSession(sessionId: string, hostId: string, surfaceId: string): void {
    this.sessionHost.set(sessionId, hostId);
    this.sessionSurface.set(sessionId, surfaceId);
  }

  hostOfSession(sessionId: string): string | undefined {
    return this.sessionHost.get(sessionId);
  }

  closeSession(sessionId: string): void {
    this.sessionHost.delete(sessionId);
    this.sessionSurface.delete(sessionId);
  }

  openSearch(searchId: string, hostId: string): void {
    this.searchHost.set(searchId, hostId);
  }

  /** The host a search runs on, forgotten as it is asked for: a search is cancelled once. */
  takeSearch(searchId: string): string | undefined {
    const hostId = this.searchHost.get(searchId);
    this.searchHost.delete(searchId);
    return hostId;
  }

  /** The host's own shell-session and search records for `hostId` are gone: tell the surfaces that held them. */
  endOnHost(hostId: string): void {
    for (const [sessionId, host] of [...this.sessionHost.entries()]) {
      if (host !== hostId) continue;
      const surfaceId = this.sessionSurface.get(sessionId);
      this.closeSession(sessionId);
      if (surfaceId !== undefined) {
        this.deps.connections.sendToSurface(surfaceId, {
          type: 'patch.terminal.exit',
          sessionId,
          code: null,
          reason: 'daemon_shutdown',
        });
      }
    }
  }

  forgetSearchesOn(hostId: string): void {
    for (const [searchId, host] of this.searchHost) {
      if (host === hostId) this.searchHost.delete(searchId);
    }
  }

  /**
   * A shell outlives a host restart under its own runner, so surfaces are told
   * nothing while the host is away; only a host still gone after the window
   * has its sessions reported lost.
   */
  armLossTimer(hostId: string): void {
    if (![...this.sessionHost.values()].some((host) => host === hostId)) return;
    clearTimeout(this.lossTimers.get(hostId));
    const timer = setTimeout(() => {
      this.lossTimers.delete(hostId);
      this.endOnHost(hostId);
    }, this.deps.lossWindowMs ?? DEFAULT_LOSS_WINDOW_MS);
    timer.unref?.();
    this.lossTimers.set(hostId, timer);
  }

  hostReturned(hostId: string): void {
    clearTimeout(this.lossTimers.get(hostId));
    this.lossTimers.delete(hostId);
  }

  dispose(): void {
    for (const t of this.lossTimers.values()) clearTimeout(t);
    this.lossTimers.clear();
  }
}
