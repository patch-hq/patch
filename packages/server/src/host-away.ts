// The one owner of "is this host away" (spec/12 § Chat status).
//
// The host link only says whether a socket is up. This module turns that, an
// announced restart and the server's own start into one answer: a host's chats
// are away as restarting (it said it was going) or offline (it went without
// saying, or did not return inside the window). Everything that wants to know
// listens here; nothing else keeps a timer or a flag for it.

/** From a host's last sign of life to its chats reading Host offline (spec/12 § Host → server disconnect). */
export const HOST_AWAY_DEADLINE_MS = 15_000;
/** The link pings a host this often, so silence is noticed within one interval of the timeout. */
export const HOST_PING_INTERVAL_MS = 1_000;
/** A link that drops and returns inside this is a blip nobody is told about. */
export const HOST_LINK_GRACE_MS = 3_000;
/**
 * How long a socket may stay silent before the link drops it: long enough that
 * one late pong from a busy machine never counts, short enough that with the
 * ping interval and the grace the chats read offline within the deadline.
 */
export const HOST_SILENCE_TIMEOUT_MS = 10_000;
/** An outage shorter than this is not written into any chat. */
export const HOST_MIN_REPORTED_OUTAGE_MS = 60_000;
/** How long a host that announced a restart, or has not yet reached a freshly started server, has to attach. */
export const HOST_RESTART_WINDOW_MS = 2 * 60_000;

export type HostAwayKind = 'restarting' | 'offline';

export interface HostAwayDeps {
  graceMs?: number;
  restartWindowMs?: number;
  /** An outage shorter than this is not reported (tests shorten it). */
  minReportedOutageMs?: number;
  now?: () => number;
  /** Whether the host's link is up right now. */
  isLinkUp: (hostId: string) => boolean;
  /** Hosts the server knows of; each gets the window to attach after the server's start. */
  hostIds: () => string[];
  /** The host's presence changed and surfaces should be told (after the grace). */
  announce: (hostId: string, status: 'online' | 'offline') => void;
  /** The host's chats are away. Called again when a restart turns into offline. */
  away: (hostId: string, kind: HostAwayKind) => void;
}

/** The span a host was offline, once it is back. */
export interface HostReturn {
  from: number;
  to: number;
}

export class HostAway {
  private readonly graceMs: number;
  private readonly windowMs: number;
  private readonly minOutageMs: number;
  private readonly now: () => number;
  private readonly graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly windowTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly restarting = new Set<string>();
  private readonly offlineSince = new Map<string, number>();
  private readonly returned = new Map<string, HostReturn>();

  constructor(private readonly deps: HostAwayDeps) {
    this.graceMs = deps.graceMs ?? HOST_LINK_GRACE_MS;
    this.windowMs = deps.restartWindowMs ?? HOST_RESTART_WINDOW_MS;
    this.minOutageMs = deps.minReportedOutageMs ?? HOST_MIN_REPORTED_OUTAGE_MS;
    this.now = deps.now ?? Date.now;
    // The server's own start: a host not attached when the window ends is offline.
    for (const hostId of deps.hostIds()) {
      if (!deps.isLinkUp(hostId)) this.openWindow(hostId);
    }
  }

  /** The host announced a restart: its chats read updating until it reattaches or the window ends. */
  announceRestart(hostId: string): void {
    this.restarting.add(hostId);
    this.openWindow(hostId);
    this.deps.away(hostId, 'restarting');
  }

  /**
   * The host's link changed. `immediate` skips the grace for a deliberate
   * disconnect or a new process taking over the same host.
   */
  linkChanged(hostId: string, status: 'online' | 'offline', immediate = false): void {
    const pending = this.graceTimers.get(hostId);
    if (pending) {
      clearTimeout(pending);
      this.graceTimers.delete(hostId);
    }
    if (status === 'online') {
      this.clearWindow(hostId);
      const announced = this.restarting.delete(hostId);
      const from = this.offlineSince.get(hostId);
      if (from !== undefined) {
        this.offlineSince.delete(hostId);
        // Only a real outage is worth a line in a chat: not a restart the host announced, and
        // not a drop so short that nobody could have been waiting on it.
        const to = this.now();
        if (!announced && to - from >= this.minOutageMs) {
          this.returned.set(hostId, { from, to });
        }
      }
      // A drop that came back inside the grace was never announced.
      if (!pending) this.deps.announce(hostId, 'online');
      return;
    }
    if (this.graceMs <= 0 || immediate) {
      this.lost(hostId);
      return;
    }
    const timer = setTimeout(() => {
      this.graceTimers.delete(hostId);
      this.lost(hostId);
    }, this.graceMs);
    timer.unref?.();
    this.graceTimers.set(hostId, timer);
  }

  /** The offline span of a host that has just returned, once; null if it was never marked offline. */
  takeReturn(hostId: string): HostReturn | null {
    const span = this.returned.get(hostId) ?? null;
    this.returned.delete(hostId);
    return span;
  }

  isRestarting(hostId: string): boolean {
    return this.restarting.has(hostId);
  }

  stop(): void {
    for (const t of this.graceTimers.values()) clearTimeout(t);
    for (const t of this.windowTimers.values()) clearTimeout(t);
    this.graceTimers.clear();
    this.windowTimers.clear();
  }

  private lost(hostId: string): void {
    this.deps.announce(hostId, 'offline');
    // An announced restart is the planned gap; only its window running out makes it offline.
    if (!this.restarting.has(hostId)) this.markOffline(hostId);
  }

  private openWindow(hostId: string): void {
    this.clearWindow(hostId);
    const timer = setTimeout(() => {
      this.windowTimers.delete(hostId);
      this.restarting.delete(hostId);
      if (!this.deps.isLinkUp(hostId)) this.markOffline(hostId);
    }, this.windowMs);
    timer.unref?.();
    this.windowTimers.set(hostId, timer);
  }

  private clearWindow(hostId: string): void {
    const t = this.windowTimers.get(hostId);
    if (t) clearTimeout(t);
    this.windowTimers.delete(hostId);
  }

  private markOffline(hostId: string): void {
    if (!this.offlineSince.has(hostId)) this.offlineSince.set(hostId, this.now());
    this.deps.away(hostId, 'offline');
  }
}
