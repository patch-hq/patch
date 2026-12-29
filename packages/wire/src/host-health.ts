// One copy of the rule for "is this host coping?": the host holds new turns
// when memory is critical.

import type { HostHealthEvent, HostStrainItem } from './events.js';

/** How often a host reports its health. */
export const HOST_HEALTH_INTERVAL_MS = 15_000;

const MEMORY_LOW_FRACTION = 0.1;
const MEMORY_CRITICAL_FRACTION = 0.04;
const SWAP_EXHAUSTED_FRACTION = 0.9;
const LOAD_PER_CPU = 4;
const EVENT_LOOP_LAG_MS = 1000;
const DISK_WARN_FRACTION = 0.9;
/** Load per core above which a host is warned about, once it has held for a few reports. */
export const CPU_WARN_LOAD_PER_CORE = 2;

export type HostReason = 'memory' | 'load' | 'lag';

export interface HostAssessment {
  reasons: HostReason[];
  /** Memory is so short that starting more work would get it killed. */
  critical: boolean;
}

/** What a single report says. */
export function assessHostHealth(
  report: Pick<
    HostHealthEvent,
    | 'memTotalBytes'
    | 'memAvailableBytes'
    | 'swapTotalBytes'
    | 'swapUsedBytes'
    | 'load1'
    | 'cpuCount'
    | 'eventLoopLagMs'
  >,
): HostAssessment {
  const reasons: HostReason[] = [];
  let critical = false;
  const { memTotalBytes: total, memAvailableBytes: available } = report;
  if (total !== undefined && total > 0 && available !== undefined) {
    const free = available / total;
    const swapGone =
      report.swapTotalBytes !== undefined &&
      report.swapTotalBytes > 0 &&
      report.swapUsedBytes !== undefined &&
      report.swapUsedBytes / report.swapTotalBytes >= SWAP_EXHAUSTED_FRACTION;
    if (free < MEMORY_LOW_FRACTION) {
      reasons.push('memory');
      critical = free < MEMORY_CRITICAL_FRACTION || swapGone;
    }
  }
  if (report.load1 / report.cpuCount > LOAD_PER_CPU) reasons.push('load');
  if (report.eventLoopLagMs > EVENT_LOOP_LAG_MS) reasons.push('lag');
  return { reasons, critical };
}

/** How long a host that looked strained when it dropped is called busy before it reads as offline. */
export const HOST_BUSY_WINDOW_MS = 120_000;

const BUSY_PREFIX = 'busy:';
const BUSY_WHY: Record<HostReason, string> = {
  memory: 'low memory',
  load: 'heavy CPU load',
  lag: 'a stalled process',
};

/** The offline reason for a host whose last report showed it struggling: `busy:load`. */
export function busyOfflineReason(reasons: HostReason[]): string | undefined {
  const first = reasons[0];
  return first === undefined ? undefined : `${BUSY_PREFIX}${first}`;
}

/**
 * Why a host dropped off, in a sentence fragment: "Mac went to sleep". A host that was
 * struggling when it went quiet reads as busy until it has been gone for HOST_BUSY_WINDOW_MS.
 */
export function describeHostOffline(
  hostName: string,
  reason: string | undefined,
  offlineForMs?: number,
): string {
  if (reason === 'asleep') return `${hostName} went to sleep`;
  if (reason?.startsWith(BUSY_PREFIX)) {
    const why = BUSY_WHY[reason.slice(BUSY_PREFIX.length) as HostReason];
    const recent = offlineForMs === undefined || offlineForMs < HOST_BUSY_WINDOW_MS;
    if (why !== undefined && recent) return `${hostName} is busy (${why}), retrying`;
    return `${hostName} is offline`;
  }
  if (reason === 'unresponsive') return `${hostName} stopped responding`;
  return `${hostName} is offline`;
}

/**
 * What a single report says the host is short of, for the warning surfaces show:
 * memory or disk 90% used, or load above two per core. Memory reads the same
 * line as `assessHostHealth`. CPU is judged on one report here; the server only
 * warns once it has held for several.
 */
export function hostStrain(
  report: Pick<
    HostHealthEvent,
    | 'memTotalBytes'
    | 'memAvailableBytes'
    | 'swapTotalBytes'
    | 'swapUsedBytes'
    | 'diskTotalBytes'
    | 'diskFreeBytes'
    | 'load1'
    | 'cpuCount'
    | 'eventLoopLagMs'
  >,
): HostStrainItem[] {
  const items: HostStrainItem[] = [];
  const assessed = assessHostHealth(report);
  const { memTotalBytes: memTotal, memAvailableBytes: memFree } = report;
  if (assessed.reasons.includes('memory') && memTotal !== undefined && memFree !== undefined) {
    items.push({
      resource: 'memory',
      usedPercent: Math.round((1 - memFree / memTotal) * 100),
      ...(assessed.critical ? { critical: true } : {}),
    });
  }
  const { diskTotalBytes: diskTotal, diskFreeBytes: diskFree } = report;
  if (diskTotal !== undefined && diskTotal > 0 && diskFree !== undefined) {
    if (1 - diskFree / diskTotal >= DISK_WARN_FRACTION) {
      items.push({ resource: 'disk', usedPercent: Math.round((1 - diskFree / diskTotal) * 100) });
    }
  }
  if (report.load1 / report.cpuCount > CPU_WARN_LOAD_PER_CORE) {
    items.push({
      resource: 'cpu',
      usedPercent: Math.round((report.load1 / report.cpuCount) * 100),
    });
  }
  return items;
}

const RESOURCE_WORDS: Record<HostStrainItem['resource'], string> = {
  disk: 'disk space',
  memory: 'memory',
  cpu: 'CPU',
};

/** The short title and the figures of a host warning, for a list of the host's problems. */
export function strainSummary(items: HostStrainItem[]): { title: string; detail: string } {
  const critical = items.some((i) => i.critical === true);
  const names = items.map((i) => RESOURCE_WORDS[i.resource]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  const detail = items
    .map((i) =>
      i.resource === 'cpu'
        ? `Load ${(i.usedPercent / 100).toFixed(1)} per core`
        : `${i.resource === 'disk' ? 'Disk' : 'Memory'} ${i.usedPercent}% used`,
    )
    .join('. ');
  const title = critical
    ? 'Almost out of memory'
    : items.length === 1 && items[0]!.resource === 'cpu'
      ? 'Heavy CPU load'
      : `Low on ${list}`;
  return { title, detail: `${detail}.` };
}

/** The words of a host warning, shared by every surface: a headline and what to read off it. */
export function describeHostStrain(
  hostName: string,
  items: HostStrainItem[],
): { text: string; critical: boolean } {
  const critical = items.some((i) => i.critical === true);
  if (critical) {
    return {
      text: `${hostName} is almost out of memory. New messages wait until memory frees up.`,
      critical,
    };
  }
  const { title, detail } = strainSummary(items);
  const lead =
    title === 'Heavy CPU load' ? 'under heavy CPU load' : title[0]!.toLowerCase() + title.slice(1);
  return { text: `${hostName} is ${lead}. ${detail}`, critical };
}
