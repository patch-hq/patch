// What this host knows about newer builds, and what it does about them
// (spec/02 § Installation): whether the server has published one, how long an
// update has been held or failing, the check on boot and every two minutes,
// the scheduled apply, and the heartbeat that proves a build on probation.

import type { Logger } from 'pino';
import type { HostLifecycle } from './hostLifecycle.js';
import { checkForUpdate, type ApplyResult } from './selfUpdate.js';
import { recordAlive } from './updateProbation.js';
import { UpdateStuckTracker } from './updateStuck.js';
import type { HostStateStore } from './hostState.js';

/** The server is asked every two minutes, the cadence it checks for releases. */
export const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 1000;
const PROBATION_BEAT_MS = 10_000;

export interface SelfUpdateServiceDeps {
  serverUrl: string;
  patchHome: string;
  version: string;
  target: string | undefined;
  hostState: Pick<HostStateStore, 'get'>;
  autoUpdateHosts: () => boolean;
  isLinkOnline: () => boolean;
  /** Re-announce the host's self-description after something here changed. */
  announce: () => void;
  logger: Logger;
  lifecycle: HostLifecycle;
}

export class SelfUpdateService {
  private published: string | undefined;
  private isAvailable = false;
  /** A hold or a failing install that has gone on long enough to tell the user. */
  readonly stuck: UpdateStuckTracker;

  constructor(private readonly deps: SelfUpdateServiceDeps) {
    this.stuck = new UpdateStuckTracker({ onChange: deps.announce });
  }

  /** The build the server has published for this host, once a check has seen one. */
  get latestVersion(): string | undefined {
    return this.published;
  }

  /** True only once a check has actually found a newer build. */
  get updateAvailable(): boolean {
    return this.isAvailable;
  }

  /**
   * Check now and on a schedule, install what is found, and beat the probation
   * heartbeat. `applyOnce` is the host's one in-flight apply.
   */
  start(applyOnce: () => Promise<ApplyResult>): void {
    const { logger, lifecycle } = this.deps;
    void this.refresh(applyOnce).catch((err: unknown) => {
      logger.warn({ err }, 'self-update: initial availability check failed');
    });
    const check = setInterval(() => {
      void this.refresh(applyOnce).catch((err: unknown) => {
        logger.warn({ err }, 'self-update: availability check failed');
      });
    }, UPDATE_CHECK_INTERVAL_MS);
    check.unref();
    lifecycle.own('update check timer', 'work', () => clearInterval(check));

    const probation = setInterval(() => {
      if (!this.deps.isLinkOnline()) return;
      try {
        recordAlive(this.deps.patchHome, this.deps.version);
      } catch (err) {
        logger.error({ err }, 'self-update: could not record the probation heartbeat');
      }
    }, PROBATION_BEAT_MS);
    probation.unref();
    lifecycle.own('update probation timer', 'work', () => clearInterval(probation));
  }

  private async refresh(applyOnce: () => Promise<ApplyResult>): Promise<void> {
    const { logger, announce } = this.deps;
    const check = await checkForUpdate({
      serverUrl: this.deps.serverUrl,
      currentVersion: this.deps.version,
      target: this.deps.target,
    });
    const before = this.published;
    this.published = check.available ? (check.version ?? undefined) : undefined;
    // A newer build published while the update is stuck changes what the report says.
    if (before !== this.published && this.stuck.current(this.published)) announce();
    if (check.available !== this.isAvailable) {
      this.isAvailable = check.available;
      logger.info(
        { updateAvailable: this.isAvailable, published: check.version, reason: check.reason },
        'self-update: availability changed',
      );
      announce();
    }
    // Reporting availability is not installing it: a host running unattended
    // jobs never has a person to press Update. `applyOnce` is safe unattended,
    // since turns, watches and terminals outlive the restart (spec/02 § Host
    // restarts). A version already attempted is not retried until a person asks.
    if (this.deps.autoUpdateHosts() && (check.available || check.awaitingArtifact)) {
      if (check.version && check.version === this.deps.hostState.get().lastAutoUpdateAttempt) {
        logger.warn(
          { version: check.version },
          'self-update: scheduled apply skipped, this version was already attempted and this host is still not on it; use Update to retry',
        );
        return;
      }
      const result = await applyOnce();
      if (!result.applied && !result.deferred) {
        logger.warn({ reason: result.message }, 'self-update: scheduled apply refused');
      }
    }
  }
}
