// The one owner of "is this host away" (spec/12 § Chat status).
//
// The host link only says whether a socket is up. This module turns that, an
// announced restart and the server's own start into one answer: a host's chats
// are away as restarting (it said it was going) or offline (it went without
// saying, or did not return inside the window). Everything that wants to know
// listens here; nothing else keeps a timer or a flag for it.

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

/** Why a host said it was going; the server's own start has none. */
export type HostRestartReason = 'update' | 'restart';

/** What the offline that ends an announced restart says, by why the host went. */
const NOT_BACK: Record<HostRestartReason, string> = {
  update: 'did not come back after the update',
  restart: 'did not come back after the restart',
};

/** A host that is away: how, and since when (ms-epoch it was first read as away). */
export interface HostAwayState {
  kind: HostAwayKind;
  since: number;
  /** Why it went, while it reads restarting. */
  reason?: HostRestartReason;
}

/** The timings tests shorten; one object, so nothing passes them on one by one. */
export interface HostAwayTimers {
  graceMs: number;
  restartWindowMs: number;
  minReportedOutageMs: number;
}

export interface HostAwayDeps {
  timers?: Partial<HostAwayTimers>;
  now?: () => number;
  /** Whether the host's link is up right now. */
  isLinkUp: (hostId: string) => boolean;
  /** Hosts the server knows of; each gets the window to attach after the server's start. */
  hostIds: () => string[];
  /** The host's presence changed and surfaces should be told (after the grace). */
  announce: (hostId: string, status: 'online' | 'offline', reason?: string) => void;
  /** The host's link is gone: what depended on it is resolved, whether or not surfaces are told. */
  lost: (hostId: string) => void;
  /** The host's chats are away. Called again when a restart turns into offline. */
  away: (hostId: string, kind: HostAwayKind) => void;
  /** The host is no longer away: its chats read their own status again. */
  back: (hostId: string) => void;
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
  private readonly away = new Map<string, HostAwayState>();
  private readonly returned = new Map<string, HostReturn>();

  constructor(private readonly deps: HostAwayDeps) {
    this.graceMs = deps.timers?.graceMs ?? HOST_LINK_GRACE_MS;
    this.windowMs = deps.timers?.restartWindowMs ?? HOST_RESTART_WINDOW_MS;
    this.minOutageMs = deps.timers?.minReportedOutageMs ?? HOST_MIN_REPORTED_OUTAGE_MS;
    this.now = deps.now ?? Date.now;
  }

  /** The server's own start: a host not attached yet reads restarting until the window ends, then offline. */
  start(): void {
    for (const hostId of this.deps.hostIds()) {
      if (!this.deps.isLinkUp(hostId)) this.announceRestart(hostId);
    }
  }

  /** How a host is away, or null while it is not. */
  awayOf(hostId: string): HostAwayState | null {
    return this.away.get(hostId) ?? null;
  }

  /** The host announced a restart: its chats read restarting until it reattaches or the window ends. */
  announceRestart(hostId: string, reason?: HostRestartReason): void {
    this.setAway(hostId, 'restarting', reason);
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
      const was = this.away.get(hostId);
      this.away.delete(hostId);
      // Only a real outage is worth a line in a chat: not a restart the host announced, and
      // not a drop so short that nobody could have been waiting on it.
      const to = this.now();
      if (was?.kind === 'offline' && to - was.since >= this.minOutageMs) {
        this.returned.set(hostId, { from: was.since, to });
      }
      // A drop that came back inside the grace was never announced.
      if (!pending) this.deps.announce(hostId, 'online');
      if (was) this.deps.back(hostId);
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

  stop(): void {
    for (const t of this.graceTimers.values()) clearTimeout(t);
    for (const t of this.windowTimers.values()) clearTimeout(t);
    this.graceTimers.clear();
    this.windowTimers.clear();
  }

  private lost(hostId: string): void {
    this.deps.lost(hostId);
    // An announced restart is the planned gap; only its window running out makes it offline.
    if (this.away.get(hostId)?.kind === 'restarting') return;
    this.deps.announce(hostId, 'offline');
    this.markOffline(hostId);
  }

  private openWindow(hostId: string): void {
    this.clearWindow(hostId);
    const timer = setTimeout(() => {
      this.windowTimers.delete(hostId);
      // A restart announced over a link that never dropped: the host did not go, so it is not away.
      if (this.deps.isLinkUp(hostId)) {
        if (this.away.delete(hostId)) this.deps.back(hostId);
        return;
      }
      const reason = this.away.get(hostId)?.reason;
      this.deps.announce(hostId, 'offline', reason && NOT_BACK[reason]);
      this.markOffline(hostId);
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
    this.setAway(hostId, 'offline');
    this.deps.away(hostId, 'offline');
  }

  /** The first reading as away is when the host went; a restart that runs out becomes offline from then. */
  private setAway(hostId: string, kind: HostAwayKind, reason?: HostRestartReason): void {
    const since = this.away.get(hostId)?.since ?? this.now();
    this.away.set(hostId, reason ? { kind, since, reason } : { kind, since });
  }
}
