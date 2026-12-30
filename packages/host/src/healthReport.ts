// How this host is coping, sampled for the host's heartbeat to the server
// (spec/03 § Host health). Memory and swap come from /proc/meminfo, so they are
// only reported on Linux: a platform that cannot measure a thing leaves it out
// rather than guessing, and the server judges only what it was told.

import { readFile } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { HOST_HEALTH_INTERVAL_MS, type HostHealthEvent } from '@patch/wire';

export interface MemInfo {
  memTotalBytes: number;
  memAvailableBytes: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
}

export function parseMeminfo(text: string): MemInfo {
  const kb = (key: string): number => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(text);
    if (!m) throw new Error(`/proc/meminfo has no ${key}`);
    return Number(m[1]) * 1024;
  };
  return {
    memTotalBytes: kb('MemTotal'),
    memAvailableBytes: kb('MemAvailable'),
    swapTotalBytes: kb('SwapTotal'),
    swapUsedBytes: kb('SwapTotal') - kb('SwapFree'),
  };
}

export interface HealthSampler {
  /** The current report. Resets the event-loop high-water mark. */
  sample(): Promise<Omit<HostHealthEvent, 'type' | 'hostId'>>;
  stop(): void;
}

/** The lag both of two consecutive windows reached. */
export function sustainedLag(previousMs: number, currentMs: number): number {
  return Math.min(previousMs, currentMs);
}

export function createHealthSampler(): HealthSampler {
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let previousLagMs = 0;
  return {
    async sample() {
      // A host is only "running slowly" when the loop stalled in two reports
      // running: one GC pause or build burst in a 15 s window is not slowness.
      const windowLagMs = loop.max / 1e6;
      const eventLoopLagMs = sustainedLag(previousLagMs, windowLagMs);
      previousLagMs = windowLagMs;
      loop.reset();
      const base = {
        load1: loadavg()[0]!,
        cpuCount: Math.max(1, cpus().length),
        eventLoopLagMs,
        intervalMs: HOST_HEALTH_INTERVAL_MS,
        topProcesses: [],
      };
      if (process.platform !== 'linux') return base;
      return { ...base, ...parseMeminfo(await readFile('/proc/meminfo', 'utf8')) };
    },
    stop() {
      loop.disable();
    },
  };
}
