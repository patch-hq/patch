// What this host reports to the server on a timer: credentials refreshed here, and how it is
// coping. Also whether it holds the machine awake on AC power.

import { assessHostHealth, HOST_HEALTH_INTERVAL_MS } from '@patch/wire';
import type { Logger } from 'pino';
import { createHealthSampler } from './healthReport.js';
import type { HostLifecycle } from './hostLifecycle.js';
import type { HostSettings } from './hostSettings.js';
import { createSleepGuard } from './sleepGuard.js';
import type { LinkPort } from './linkPort.js';

export interface HostHealthDeps extends Pick<LinkPort, 'send' | 'isLinkOnline'> {
  hostId: string;
  logger: Logger;
  lifecycle: HostLifecycle;
  settings: Pick<HostSettings, 'keepAwakeOnAc'>;
  /** Let go of the chat session that has been idle longest. */
  releaseMemory: () => Promise<unknown>;
}

export function startHostHealth(d: HostHealthDeps) {
  const { logger } = d;

  // The server's queue holds back new turns while this host's memory is critically short.
  const sampler = createHealthSampler();
  const report = async (): Promise<void> => {
    let sample: Awaited<ReturnType<typeof sampler.sample>>;
    try {
      sample = await sampler.sample();
    } catch (err) {
      logger.error({ err }, 'host health: could not sample this host');
      return;
    }
    if (d.isLinkOnline()) d.send({ type: 'host.health', hostId: d.hostId, ...sample });
    if (assessHostHealth(sample).critical) await d.releaseMemory();
  };
  const timer = setInterval(() => void report(), HOST_HEALTH_INTERVAL_MS);
  timer.unref();

  const sleepGuard = createSleepGuard({ logger });
  if (d.settings.keepAwakeOnAc) sleepGuard.holdWhilePluggedIn();
  d.lifecycle.own('sleep guard hold', 'work', () => sleepGuard.releasePluggedInHold());

  return {
    sleepGuard,
    /** Stop sampling; first in shutdown, so nothing is sampled while turns are let go. */
    stop(): void {
      clearInterval(timer);
      sampler.stop();
    },
  };
}
