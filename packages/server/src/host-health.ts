// Works out why a host dropped off (spec/03 § Host health). A host sends a
// `host.health` report with every heartbeat; the last one, with whether the
// host said it was going to sleep, is what explains a `host.offline`.
// It also works out what a host is running short of, for the warning surfaces show.

import {
  assessHostHealth,
  busyOfflineReason,
  hostStrain,
  type HostHealthEvent,
  type HostStrainItem,
  type WireEvent,
} from '@patch/wire';

/** A sleep report this close to (or after) the last heartbeat explains the host dropping off. */
const SLEEP_SLACK_MS = 30_000;

export interface HostHealthTrackerDeps {
  now?: () => number;
  /** A host's memory went critical or recovered. */
  onCriticalChange?: (hostId: string) => void;
  /** What a host is short of changed (a resource crossed its line either way). */
  onStrainChange?: (hostId: string) => void;
}

/** Reports in a row that load must be high before a host is warned about CPU: one burst is not strain. */
const CPU_REPORTS_TO_WARN = 3;

interface HostRecord {
  lastReportAt: number;
  report: HostHealthEvent;
  /** Consecutive reports whose load was over the line. */
  cpuStreak: number;
}

export class HostHealthTracker {
  private readonly hosts = new Map<string, HostRecord>();
  /** When each host's own desktop app said it was going to sleep; gone again once it wakes. */
  private readonly asleepAt = new Map<string, number>();
  /** Why each host that is down went down, as far as we could tell. */
  private readonly offlineReasons = new Map<string, string>();
  private readonly now: () => number;

  constructor(private readonly deps: HostHealthTrackerDeps = {}) {
    this.now = deps.now ?? Date.now;
  }

  observe(event: WireEvent): void {
    if (event.type === 'host.online') {
      this.offlineReasons.delete(event.hostId);
      return;
    }
    if (event.type === 'host.offline') {
      this.noteOffline(event.hostId);
      const hadStrain = this.strain(event.hostId).length > 0;
      this.hosts.delete(event.hostId);
      if (hadStrain) this.deps.onStrainChange?.(event.hostId);
      return;
    }
    if (event.type !== 'host.health') return;
    const was = this.critical(event.hostId);
    const wasStrain = strainKey(this.strain(event.hostId));
    const prev = this.hosts.get(event.hostId);
    const cpuHigh = hostStrain(event).some((i) => i.resource === 'cpu');
    this.hosts.set(event.hostId, {
      lastReportAt: this.now(),
      report: event,
      cpuStreak: cpuHigh ? (prev?.cpuStreak ?? 0) + 1 : 0,
    });
    if (was !== this.critical(event.hostId)) this.deps.onCriticalChange?.(event.hostId);
    if (wasStrain !== strainKey(this.strain(event.hostId)))
      this.deps.onStrainChange?.(event.hostId);
  }

  /** What the host is short of now: memory and disk at once, CPU once load has held for a few reports. */
  strain(hostId: string): HostStrainItem[] {
    const rec = this.hosts.get(hostId);
    if (rec === undefined) return [];
    return hostStrain(rec.report).filter(
      (i) => i.resource !== 'cpu' || rec.cpuStreak >= CPU_REPORTS_TO_WARN,
    );
  }

  /** The host's last report says it is critically short of memory. */
  critical(hostId: string): boolean {
    const rec = this.hosts.get(hostId);
    return rec !== undefined && assessHostHealth(rec.report).critical;
  }

  /** The host's own desktop app reported going to sleep, or being awake again. */
  noteAsleep(hostId: string, asleep: boolean): void {
    if (asleep) {
      if (!this.asleepAt.has(hostId)) this.asleepAt.set(hostId, this.now());
    } else {
      this.asleepAt.delete(hostId);
    }
  }

  /** Why a host that is down went down: its last heartbeat, and whether its host said it slept. */
  offlineReason(hostId: string): string | undefined {
    return this.offlineReasons.get(hostId);
  }

  private noteOffline(hostId: string): void {
    const rec = this.hosts.get(hostId);
    if (rec === undefined) return; // never reported: nothing to explain it with
    const slept = this.asleepAt.get(hostId);
    const reason =
      slept !== undefined && slept >= rec.lastReportAt - SLEEP_SLACK_MS
        ? 'asleep'
        : (busyOfflineReason(assessHostHealth(rec.report).reasons) ?? 'unresponsive');
    this.offlineReasons.set(hostId, reason);
  }
}

/** Two strains are the same warning when they name the same resources within five points: surfaces are not told of every wobble. */
function strainKey(items: HostStrainItem[]): string {
  return items
    .map((i) => `${i.resource}:${Math.floor(i.usedPercent / 5)}:${i.critical === true}`)
    .join(',');
}
