// What this host knows about newer builds and what it does about them: check, stage, apply once, probation heartbeat.

import { tmpdir } from 'node:os';
import { OUT_OF_BAND_SEQ } from '@patch/wire';
import type { Logger } from 'pino';
import type { HostLifecycle } from './hostLifecycle.js';
import type { HostStateStore } from './hostState.js';
import { countUpdateAttempt } from './runDiag.js';
import {
  checkForUpdate,
  createArtifactWait,
  createUpdateGate,
  describeUpdateRefusal,
  pruneStaged,
  requestUpdate,
  stagedBuild,
  stageUpdate,
  sweepUpdateWorkDirs,
  updateWorkRoot,
  waitForCallsToEnd,
  type ApplyResult,
} from './selfUpdate.js';
import { recordAlive } from './updateProbation.js';
import type { LinkPort } from './linkPort.js';
import { installErrorText, UpdateStuckTracker } from './updateStuck.js';

/** The server is asked every two minutes, the cadence it checks for releases. */
export const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 1000;
const PROBATION_BEAT_MS = 10_000;
/** A scheduled check does not retry a build it attempted more recently than this; a failed install is tried again after it. */
export const AUTO_UPDATE_RETRY_MS = 30 * 60 * 1000;

export interface SelfUpdateServiceDeps extends Pick<LinkPort, 'send' | 'isLinkOnline'> {
  serverUrl: string;
  internalToken: string;
  patchHome: string;
  version: string;
  target: string | undefined;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  autoUpdateHosts: () => boolean;
  /** Calls open on this host; an update waits for the last to end. */
  activeCalls: () => number;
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
  /** A newer build is published but this host's artifact is still being built. */
  pending = false;
  /** Why the last update attempt was refused, in the words a surface shows. */
  refused: string | undefined;
  /** An update is ready and waiting for the last open call to end. */
  waitingForCalls = false;
  private staging: Promise<void> | null = null;
  private callWait: Promise<void> | null = null;
  /** Joins every caller (`host.update` and the local control command) onto one in-flight attempt. */
  private readonly gate = createUpdateGate();
  /** A deploy publishes the artifact a minute or two after the version bump; only a build still missing after that is shown. */
  private readonly artifactWait = createArtifactWait({
    onPendingChange: (pending) => {
      this.pending = pending;
      this.deps.announce();
    },
    onGiveUp: (message) => {
      this.deps.logger.warn({ reason: message }, 'host.update refused (artifact never appeared)');
      this.deps.send({
        type: 'chat.error',
        chatId: 'pending-spawn',
        error: { code: 'invalid_frame', message: describeUpdateRefusal(message) },
        seq: OUT_OF_BAND_SEQ,
      });
      this.deps.announce();
    },
  });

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

  /** Clear stale state, check now and on a schedule, install what is found, beat the probation heartbeat. */
  start(): void {
    const { logger, lifecycle } = this.deps;
    const applyOnce = (): Promise<ApplyResult> => this.update();
    this.sweep();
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
    // Unattended hosts have no one to press Update; turns, watches and terminals outlive the restart. A version attempted within the retry window is left alone, so a restart loop cannot hammer a broken build; after it, a failed install is tried again.
    if (this.deps.autoUpdateHosts() && (check.available || check.awaitingArtifact)) {
      const { lastAutoUpdateAttempt, lastAutoUpdateAttemptAt } = this.deps.hostState.get();
      if (
        check.version &&
        check.version === lastAutoUpdateAttempt &&
        Date.now() - (lastAutoUpdateAttemptAt ?? 0) < AUTO_UPDATE_RETRY_MS
      ) {
        logger.warn(
          { version: check.version, retryAfterMs: AUTO_UPDATE_RETRY_MS },
          'self-update: scheduled apply skipped, this version was attempted recently and this host is still not on it; it is retried automatically after the retry window, or use Update now',
        );
        return;
      }
      const result = await applyOnce();
      if (!result.applied && !result.deferred) {
        logger.warn({ reason: result.message }, 'self-update: scheduled apply refused');
      }
    }
  }

  /** Anything staged that is no longer ahead goes, and so do update folders an older build left. */
  private sweep(): void {
    const { patchHome, logger } = this.deps;
    pruneStaged(patchHome, this.deps.version);
    try {
      const removed = [updateWorkRoot(patchHome), tmpdir()].flatMap((root) =>
        sweepUpdateWorkDirs(root, undefined, undefined, (name, err) =>
          logger.error(
            { err, folder: name },
            'self-update: could not sweep update folder, skipped',
          ),
        ),
      );
      if (removed.length) logger.info({ removed }, 'self-update: swept leftover update folders');
    } catch (err) {
      logger.error({ err }, 'self-update: sweeping leftover update folders failed');
    }
  }

  /** Update now: check, wait out a build still being published, install. Safe to call from any caller. */
  async update(): Promise<ApplyResult> {
    const { serverUrl, version, target } = this.deps;
    const result = await requestUpdate({
      logger: this.deps.logger,
      artifactWait: this.artifactWait,
      check: () => checkForUpdate({ serverUrl, currentVersion: version, target }),
      apply: () => this.install(),
    });
    const refused =
      !result.applied && !result.deferred ? describeUpdateRefusal(result.message) : undefined;
    // A failed install is a stuck update once it has gone on a while; a refusal with
    // nothing newer to install (or a build not yet published) is not.
    if (refused !== undefined && this.isAvailable) {
      this.stuck.begin('install', installErrorText(result.message));
    } else {
      this.stuck.end('install');
    }
    if (refused !== this.refused) {
      this.refused = refused;
      this.deps.announce();
    }
    return result;
  }

  /** Download a build ahead of the server's restart, so the restart can swap to it at once. */
  stage(version: string): void {
    const { logger } = this.deps;
    if (!this.deps.autoUpdateHosts()) {
      logger.info({ version }, 'self-update: not staging (auto-update is off on this host)');
      return;
    }
    if (version === this.deps.version || this.staging) return;
    const { serverUrl, internalToken, patchHome, target } = this.deps;
    this.staging = stageUpdate({
      serverUrl,
      internalToken,
      currentVersion: this.deps.version,
      target,
      patchHome,
      version,
    })
      .then((r) =>
        logger[r.staged ? 'info' : 'error']({ version, result: r.message }, 'self-update: stage'),
      )
      .catch((err: unknown) => logger.error({ err, version }, 'self-update: stage crashed'))
      .finally(() => {
        this.staging = null;
      });
  }

  /** The server is restarting into `version`: install it now if staged, else the two-minute check takes over. */
  swapToStaged(version: string | null): void {
    const { logger, patchHome } = this.deps;
    if (!version || version === this.deps.version || !this.deps.autoUpdateHosts()) return;
    if (!stagedBuild(patchHome, version)) {
      logger.warn(
        { version },
        'self-update: server restarting into a build not staged here; the scheduled check (every two minutes) will update it',
      );
      return;
    }
    logger.info(
      { version },
      'self-update: server restarting into the staged build; installing it now',
    );
    void this.install(version).then(
      (r) =>
        logger[r.applied ? 'info' : 'error'](
          { result: r.message },
          'self-update: staged swap finished',
        ),
      (err: unknown) => logger.error({ err }, 'self-update: staged swap failed'),
    );
  }

  /** An update restarts the host, which would cut a live call: wait, however long, for the last to end. */
  private async install(stagedVersion?: string): Promise<ApplyResult> {
    const { logger } = this.deps;
    this.callWait ??= waitForCallsToEnd({
      activeCount: this.deps.activeCalls,
      logger,
      onWaiting: (waiting) => {
        this.waitingForCalls = waiting;
        if (waiting) this.stuck.begin('call');
        else this.stuck.end('call');
        this.deps.announce();
      },
    }).finally(() => {
      this.callWait = null;
    });
    await this.callWait;
    const { serverUrl, internalToken, version, target, patchHome } = this.deps;
    return this.gate({
      serverUrl,
      ...(stagedVersion ? { stagedVersion } : {}),
      internalToken,
      currentVersion: version,
      target,
      patchHome,
      // Recorded only once the installer is about to run, so a deferred or artifact-pending
      // apply leaves the version free to retry.
      onInstallStart: (v) => {
        this.deps.hostState.update({
          lastAutoUpdateAttempt: v,
          lastAutoUpdateAttemptAt: Date.now(),
        });
        try {
          logger.info(
            { version: v, attempt: countUpdateAttempt(patchHome, v) },
            'self-update: install attempt',
          );
        } catch (err) {
          logger.error({ err }, 'self-update: could not count the install attempt');
        }
      },
      logger,
    });
  }
}
