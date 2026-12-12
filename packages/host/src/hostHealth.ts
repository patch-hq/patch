// What this host reports to the server on a timer: credentials refreshed here, and how it is
// coping. Also whether it holds the machine awake on AC power.

import { assessHostHealth, HOST_HEALTH_INTERVAL_MS } from '@patch/wire';
import type { Logger } from 'pino';
import type { ClaudeAccounts } from './accounts/claudeAccounts.js';
import type { CodexAccounts } from './codexAccounts.js';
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
  claudeAccounts: Pick<ClaudeAccounts, 'reportRefreshedCredentials'>;
  codexAccounts: Pick<CodexAccounts, 'refreshedLogins'>;
  /** Let go of the chat session that has been idle longest. */
  releaseMemory: () => Promise<unknown>;
}

export function startHostHealth(d: HostHealthDeps) {
  const { logger } = d;

  // Checked on a timer rather than hooked into each refresh path, so a refresh done by
  // Claude Code or Codex themselves is caught as well as patch's own.
  const credentials = setInterval(() => {
    d.claudeAccounts.reportRefreshedCredentials();
    d.codexAccounts.refreshedLogins().then(
      (logins) => {
        for (const refreshed of logins) {
          d.send({
            type: 'settings.secret_update',
            hostId: d.hostId,
            update: { backendId: 'codex', ...refreshed },
          });
        }
      },
      (err) => logger.error({ err }, 'host health: could not read Codex logins'),
    );
  }, 60_000);
  credentials.unref();
  d.lifecycle.own('credential report timer', 'work', () => clearInterval(credentials));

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
