// What this host does about newer builds: check, download, hand over to the build's own
// installer, and keep the record of how it went. Everything it reports is derived from the
// record (record.ts), and when and whether to try again is policy.ts. The one timer it keeps
// is armed from the record: the next retry, the moment the update counts as stuck, or the
// slow poll, whichever is first.
//
// A check happens on start, on every reconnect, when the server pushes `host.update`, when
// auto-update is switched on and when a call ends. The poll is the backstop for a host that
// is connected but was not pushed to: the server pushes only to hosts outside the supported
// window, and a missed push would otherwise go unnoticed until the next restart.

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions, type HostInfoEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { HostLifecycle } from '../hostLifecycle.js';
import { personsEnv } from '../launchEnv.js';
import { chatTokenSecretPath } from '../localKey.js';
import { failureOf, runInstaller as defaultRunInstaller } from './apply.js';
import { currentVersion, flipCurrent, versionDir } from './current.js';
import { FetchError, fetchBuild } from './fetch.js';
import { checkForUpdate, type AvailableRelease, type ReleaseSource } from './manifest.js';
import {
  afterFailure,
  afterHold,
  afterSuccess,
  askedOutcome,
  askedWaits,
  nextWakeAt,
  retryDue,
  withoutAskers,
  withWanted,
} from './policy.js';
import { projectStatus, updateFlags, type CheckRefusal } from './project.js';
import {
  emptyRecord,
  updateRecord,
  type UpdateCode,
  type UpdatePhase,
  type UpdateRecord,
} from './record.js';
import { pruneVersions } from './prune.js';
import { reconcile, updateWorkRoot } from './reconcile.js';
import { dropStaged, pruneStaged, stageUpdate, stagedRelease } from './stage.js';

export interface ApplyResult {
  applied: boolean;
  message: string;
  /** The update is real and will apply, but not yet: a call is open, or the build is still being published. */
  deferred?: boolean;
  /** The server could not be asked, so whether there is an update is not known. */
  unchecked?: boolean;
}

export interface UpdateServiceDeps {
  /** Where the server is now: it can move (spec/11 § Moving the server), so a function is read at each use. */
  serverUrl: string | (() => string);
  patchHome: string;
  version: string;
  target: string | undefined;
  autoUpdateHosts: () => boolean;
  /** Calls open on this host; an update waits for the last to end. */
  activeCalls: () => number;
  /** A message to a chat that asked for an update, once the update has ended. */
  tell: (chatId: string, message: string) => void;
  /** Re-announce the host's self-description after something here changed. */
  announce: () => void;
  logger: Logger;
  lifecycle: HostLifecycle;
  now?: () => number;
  fetchImpl?: typeof fetch;
  /** Test hooks: the key a test signs its releases with, and stand-ins so a unit test starts no process. */
  releasePublicKey?: string;
  runInstaller?: typeof defaultRunInstaller;
}

/** Who asked: the schedule, a refusal by the server, or a person (or a call ending) who wants it now. */
type Mode = 'scheduled' | 'refused' | 'manual';

export class UpdateService {
  private rec: UpdateRecord = emptyRecord();
  private lastCheckAt = 0;
  /** What the server last served in place of a signed release; gone once a check reads one. */
  private refusal: CheckRefusal | undefined;
  /** The version the server runs, from its greeting; unknown until this host has authenticated. */
  private serverVersion: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flight: Promise<ApplyResult> | null = null;
  private staging: Promise<void> | null = null;
  private readonly now: () => number;
  /** Requests still open for a chat: each is its chat's answer, so nothing is told meanwhile. */
  private answering = 0;
  /** Who asked for the update a call is holding; a person's request outlasts the schedule's. */
  private held: Mode | undefined;
  /** This host has finished starting, so a chat can be told something. */
  private isReady = false;

  constructor(private readonly deps: UpdateServiceDeps) {
    this.now = deps.now ?? Date.now;
    deps.lifecycle.own('update timer', 'work', () => clearTimeout(this.timer));
  }

  /**
   * The server greeted with the version it runs. An unattended update never goes past it: a
   * newer build waits for the server to restart into it (`swapToStaged`), or for the next check
   * once the server runs it. A greeting carries no version from an older server: nothing is known.
   */
  serverRunning(version: string | undefined): void {
    this.serverVersion = version;
  }

  /** An update is being installed: the restart that comes next is its own. */
  installing(): boolean {
    return this.rec.attempt !== undefined;
  }

  /** The record as the host reports it: the `update` status and the flags derived from it. */
  report(): Pick<
    HostInfoEvent,
    'update' | 'updateAvailable' | 'updatePending' | 'updateRefused' | 'updateWaitingForCalls'
  > {
    const now = this.now();
    return {
      update: projectStatus(this.rec, now, this.refusal),
      ...updateFlags(this.rec, this.refusal),
    };
  }

  /** Settle what an earlier run left, and check. */
  start(): void {
    void this.init().catch((err: unknown) =>
      this.deps.logger.error({ err }, 'self-update: start failed'),
    );
  }

  private async init(): Promise<void> {
    const { patchHome, version, logger } = this.deps;
    this.rec = await reconcile({
      patchHome,
      version,
      report: (m) => logger.error(m),
      now: this.now,
    });
    pruneStaged(patchHome, version);
    this.deps.announce();
    this.checkNow();
  }

  /** This host has finished starting. If an update brought it here, that update is done. Every version nothing needs any more goes. */
  async ready(): Promise<void> {
    const { patchHome, version, logger } = this.deps;
    await this.change((r) => afterSuccess(r, version, this.now()));
    this.isReady = true;
    await this.tellAskers();
    pruneVersions(patchHome, (m) => logger.error(m));
  }

  /** Ask the server now and, on an unattended host, install what is found. */
  checkNow(): void {
    void this.run(this.allowed() ? 'manual' : 'scheduled')
      .then((result) => this.tellAskers(result))
      .catch((err: unknown) => this.deps.logger.warn({ err }, 'self-update: check failed'));
  }

  /** The last open call has ended: an update held for it goes now. */
  callsEnded(): void {
    if (this.held && this.rec.outcome?.result === 'held') {
      void this.run(this.held)
        .then((result) => this.tellAskers(result))
        .catch((err: unknown) =>
          this.deps.logger.error({ err }, 'self-update: install after a call failed'),
        );
    }
  }

  /**
   * The record is a plain file others can write, so a request on it counts only while this file holds
   * its proof. It is named as a copy of a key file, which a chat's agent is kept out of (keyGuard.ts).
   */
  private get approval(): string {
    return `${chatTokenSecretPath(this.deps.patchHome)}.update`;
  }

  private allowed(): boolean {
    return (
      askedWaits(this.rec) &&
      existsSync(this.approval) &&
      readFileSync(this.approval, 'utf8') === this.rec.asked!.proof
    );
  }

  /** Update now, whatever the schedule says. Safe to call from any caller. */
  update(): Promise<ApplyResult> {
    return this.run('manual');
  }

  /** The update `chatId` was allowed has not been answered for yet: asking again is the same request. */
  owes(chatId: string): boolean {
    return this.rec.asked?.chatIds.includes(chatId) ?? false;
  }

  /**
   * The update a chat was allowed. On the record before anything runs: the restart it brings ends the
   * request, and a hold can outlast it.
   */
  async updateFor(chatId: string): Promise<ApplyResult> {
    const result = await this.answer(chatId);
    // Another chat may have been waiting on the same update.
    await this.tellAskers(result);
    return result;
  }

  private async answer(chatId: string): Promise<ApplyResult> {
    this.answering++;
    try {
      const ended = this.owes(chatId) ? askedOutcome(this.rec) : undefined;
      if (ended) {
        await this.change((r) => withoutAskers(r, [chatId]));
        return { applied: ended.result === 'succeeded', message: ended.message };
      }
      await this.change((r) => {
        const proof = randomUUID();
        writeFileSync(this.approval, proof, { mode: 0o600 });
        const chatIds = [...new Set([...(r.asked?.chatIds ?? []), chatId])];
        return { ...r, asked: { chatIds, at: r.asked?.at ?? this.now(), proof } };
      });
      // One already under way is this one, unless it was only the schedule's and chose not to install.
      const underWay = this.flight && (await this.flight);
      const result =
        underWay && (underWay.applied || underWay.deferred) ? underWay : await this.run('manual');
      // Nothing more will happen, and this is the chat's answer. An installed one is told by the new host.
      if (!result.applied && !result.deferred) {
        await this.change((r) => withoutAskers(r, [chatId]));
      }
      return result;
    } finally {
      this.answering--;
    }
  }

  /** Tells the chats that asked how the update went, once it has ended. */
  private async tellAskers(result?: ApplyResult): Promise<void> {
    const { asked } = this.rec;
    if (!asked || !this.isReady || this.answering > 0) return;
    const ended = askedOutcome(this.rec);
    // Between the request and this check the build may have been put here some other way, or withdrawn.
    const nothing =
      askedWaits(this.rec) && result !== undefined && !result.unchecked && !result.deferred;
    if (!ended && !nothing) return;
    const said = !ended
      ? `had nothing to install: ${result!.message}`
      : ended.result === 'succeeded'
        ? `is done: ${ended.message}`
        : `did not go through: ${ended.message}`;
    for (const chatId of asked.chatIds) {
      this.deps.tell(chatId, `[patch] The update of Patch you asked for ${said}`);
    }
    await this.change((r) => withoutAskers(r, asked.chatIds));
  }

  /**
   * The server will not talk to this host: it is ahead of it. A refused host never gets a
   * greeting, so it cannot learn what the server runs; the refusal itself says the server runs
   * a build this host cannot match. It updates at once, but a build already rejected waits for
   * a newer one, so a refusal that repeats every few seconds is not a retry loop.
   */
  serverAhead(): Promise<ApplyResult> {
    return this.run('refused');
  }

  private run(mode: Mode): Promise<ApplyResult> {
    if (this.flight) return this.flight;
    const flight = this.once(mode).finally(() => {
      this.flight = null;
      this.arm();
      this.deps.announce();
    });
    this.flight = flight;
    return flight;
  }

  private arm(): void {
    clearTimeout(this.timer);
    const now = this.now();
    this.timer = setTimeout(
      () => this.checkNow(),
      nextWakeAt(this.rec, now, this.lastCheckAt) - now,
    );
    this.timer.unref();
  }

  private async change(change: (r: UpdateRecord) => UpdateRecord): Promise<void> {
    this.rec = await updateRecord(this.deps.patchHome, (m) => this.deps.logger.error(m), change);
    // An approval is for one update: once that has begun or ended, a copy of the request is worth nothing.
    if (!askedWaits(this.rec)) rmSync(this.approval, { force: true });
    this.deps.announce();
  }

  private serverUrl(): string {
    const { serverUrl } = this.deps;
    return typeof serverUrl === 'function' ? serverUrl() : serverUrl;
  }

  /** An unattended update goes only as far as the server runs; with the server's version unknown, it waits. */
  private serverHasIt(wanted: string): boolean {
    if (this.serverVersion === undefined) return false;
    return (compareVersions(wanted, this.serverVersion) ?? 0) <= 0;
  }

  private source(): ReleaseSource {
    const { fetchImpl, releasePublicKey } = this.deps;
    return {
      serverUrl: this.serverUrl(),
      ...(fetchImpl ? { fetchImpl } : {}),
      ...(releasePublicKey ? { releasePublicKey } : {}),
    };
  }

  private async once(mode: Mode): Promise<ApplyResult> {
    const { version, target, logger } = this.deps;
    const check = await checkForUpdate({ ...this.source(), currentVersion: version, target });
    const now = this.now();
    this.lastCheckAt = now;
    if (check.failed) {
      logger.warn({ reason: check.reason }, 'self-update: could not check');
      // An unreachable server says nothing about what it publishes, so what was known stands.
      if (check.failed === 'refused') {
        this.refusal = { message: check.reason, at: now, since: this.refusal?.since ?? now };
      }
      return { applied: false, unchecked: true, message: check.reason };
    }
    this.refusal = undefined;
    const wanted =
      check.available || check.awaitingArtifact ? (check.version ?? undefined) : undefined;
    await this.change((r) => withWanted(r, wanted));
    if (wanted === undefined) return { applied: false, message: check.reason };
    if (mode === 'scheduled' && !this.serverHasIt(wanted)) {
      return {
        applied: false,
        deferred: true,
        message: `${wanted} waits for the server to run it`,
      };
    }
    const id = randomUUID();
    if (check.awaitingArtifact) {
      await this.change((r) =>
        afterFailure(r, id, wanted, { code: 'artifact-pending', message: check.reason }, now),
      );
      return {
        applied: false,
        deferred: true,
        message: `${wanted} is still being built for this host — will update as soon as it is published`,
      };
    }
    const declined =
      (mode === 'scheduled' && !this.deps.autoUpdateHosts()) ||
      (mode !== 'manual' && !retryDue(this.rec, now));
    if (declined) {
      return { applied: false, message: `${wanted} is available` };
    }
    if (this.deps.activeCalls() > 0) {
      this.held = this.held === 'manual' ? 'manual' : mode;
      await this.change((r) => afterHold(r, id, wanted, now));
      logger.info(
        { version: wanted },
        'self-update: a call is open; holding the update until it ends',
      );
      return {
        applied: false,
        deferred: true,
        message: 'a call is open; will update when it ends',
      };
    }
    return this.attempt(id, wanted, () => this.build(this.source(), check.release!, id));
  }

  /** The build to install, verified and unpacked for this attempt alone. */
  private build(source: ReleaseSource, release: AvailableRelease, id: string): Promise<string> {
    return fetchBuild({
      ...source,
      release,
      work: join(updateWorkRoot(this.deps.patchHome), id),
      onVerify: () => void this.phase('verify'),
    });
  }

  /** The same, from what was staged. One that no longer verifies is dropped, and the retry downloads it again. */
  private async stagedBuild(source: ReleaseSource, id: string): Promise<string> {
    const { patchHome, version, target, releasePublicKey } = this.deps;
    try {
      const check = await checkForUpdate({
        ...source,
        currentVersion: version,
        target,
        ...(releasePublicKey ? { releasePublicKey } : {}),
      });
      if (!check.release) throw new Error(check.reason);
      return await this.build(source, check.release, id);
    } catch (err) {
      dropStaged(patchHome);
      throw new FetchError('disk', `the staged build is not usable: ${(err as Error).message}`);
    }
  }

  private phase(phase: UpdatePhase): Promise<void> {
    return this.change((r) => (r.attempt ? { ...r, attempt: { ...r.attempt, phase } } : r));
  }

  private async attempt(
    id: string,
    version: string,
    build: () => Promise<string>,
  ): Promise<ApplyResult> {
    this.held = undefined;
    const { patchHome, version: from, logger } = this.deps;
    const work = join(updateWorkRoot(patchHome), id);
    const fail = async (code: UpdateCode, message: string): Promise<ApplyResult> => {
      rmSync(work, { recursive: true, force: true });
      logger.error({ from, to: version, code, reason: message }, 'self-update: failed');
      await this.change((r) => afterFailure(r, id, version, { code, message }, this.now()));
      return { applied: false, message };
    };
    const rollbackTarget = versionDir(patchHome, from);
    if (!existsSync(rollbackTarget)) {
      return fail(
        'installer',
        `the running version ${from} is not kept at ${rollbackTarget}, so a failed update could not be rolled back`,
      );
    }
    await this.change((r) => ({
      ...r,
      attempt: { id, from, to: version, startedAt: this.now(), phase: 'download' },
    }));
    let extracted: string;
    try {
      extracted = await build();
    } catch (err) {
      return fail(err instanceof FetchError ? err.code : 'network', (err as Error).message);
    }
    await this.phase('activate');
    const logPath = join(patchHome, 'logs', 'self-update.log');
    logger.info(
      { from, to: version, installer: join(extracted, 'install') },
      'self-update: handing over to the installer',
    );
    const exit = await (this.deps.runInstaller ?? defaultRunInstaller)({
      cmd: join(extracted, 'install'),
      args: ['--non-interactive'],
      env: { ...personsEnv(), PATCH_UPDATE_ATTEMPT: id },
      logPath,
      onSpawn: (pid) =>
        void this.change((r) =>
          r.attempt ? { ...r, attempt: { ...r.attempt, installerPid: pid } } : r,
        ),
    }).catch((err: unknown) => ({
      code: null,
      signal: null,
      timedOut: false,
      output: (err as Error).message,
    }));
    if (exit.code === 0) {
      // The installer restarts the host onto the new build, which ends this process; reaching
      // here means the restart did not take this host down. The new host settles the attempt.
      logger.info({ to: version }, 'self-update: installer finished');
      return { applied: true, message: `updated ${from} → ${version}` };
    }
    // An installer that exits non-zero leaves `current` where it found it. If it did not, say so and put it back.
    if (currentVersion(patchHome) !== from) {
      logger.error(
        { from, to: version },
        'self-update: the installer failed but left `current` moved; putting it back',
      );
      flipCurrent(patchHome, from);
    }
    const failure = failureOf(exit);
    return fail(failure.code, failure.message);
  }

  /** Whether `version` already failed here and is not due another try: the same rule every unattended route follows. */
  private rejected(version: string): boolean {
    return !retryDue({ ...this.rec, wanted: version }, this.now());
  }

  /** Download a build ahead of the server's restart, so the restart can swap to it at once. */
  stage(version: string): void {
    const { logger } = this.deps;
    if (!this.deps.autoUpdateHosts()) {
      logger.info({ version }, 'self-update: not staging (auto-update is off on this host)');
      return;
    }
    if (version === this.deps.version || this.staging) return;
    if (this.rejected(version)) {
      logger.info({ version }, 'self-update: not staging (this build was put back)');
      return;
    }
    const { patchHome, target } = this.deps;
    this.staging = stageUpdate({
      ...this.source(),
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

  /** The server is restarting into `version`: install it now if staged, else the next check takes over. */
  swapToStaged(version: string | null): void {
    const { logger, patchHome } = this.deps;
    if (!version || version === this.deps.version || !this.deps.autoUpdateHosts()) return;
    if (this.rejected(version)) {
      logger.info({ version }, 'self-update: not installing the staged build (it was put back)');
      return;
    }
    const staged = stagedRelease(patchHome, version);
    if (!staged) {
      logger.warn(
        { version },
        'self-update: server restarting into a build not staged here; the next check will update it',
      );
      return;
    }
    logger.info(
      { version },
      'self-update: server restarting into the staged build; installing it now',
    );
    // The server is down, so there is nothing to ask it: the staged build is the check.
    if (this.flight) return;
    const id = randomUUID();
    this.flight = this.change((r) => withWanted(r, version))
      .then(() => this.attempt(id, version, () => this.stagedBuild(staged, id)))
      .finally(() => {
        this.flight = null;
        this.arm();
        this.deps.announce();
      });
    void this.flight.catch((err: unknown) =>
      logger.error({ err }, 'self-update: staged swap failed'),
    );
  }
}
