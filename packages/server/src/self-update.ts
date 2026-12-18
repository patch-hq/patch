// The server updating itself to the release its channel mirrored.
//
// The release mirror (release-mirror.ts) brings each new release into
// downloads/, the server's own included (downloads/server-release/). When that
// release is newer than the one running, this installs it: the release's own
// installer, unpacked under <home>/updates/, does what it does for a person at a
// shell — copies the release in, swaps `current`, restarts the unit and waits
// for /api/healthz to report the new commit.
//
// The installer restarts this process, so it cannot run inside it: systemd
// would stop it with the rest of the unit halfway through. It runs as a
// transient unit of its own (`systemd-run --user`), whose output is in
// `journalctl --user -u <unit>`.
//
// Only a server installed as a user unit can do that for itself. Anything else
// (a system unit, which needs root to install; Docker; no systemd) is told
// plainly, once per release, what to run instead. NO FALLBACK: a failure is
// logged loudly with where to look, and the same release is tried again later.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readMirrorState } from './release-mirror.js';

/** How often a deferral that is still going is logged as an error, so a stuck update is never quiet. */
export const DEFER_ALERT_EVERY_MS = 30 * 60 * 1000;

/** A migration whose progress has stood still this long is stuck, and no longer holds an install back. */
export const MIGRATION_STALL_MS = 10 * 60 * 1000;

/** Between attempts at the same release, so a failing install is not a loop. */
export const RETRY_AFTER_MS = 30 * 60 * 1000;

function parse(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Is `candidate` a newer release than `running`? Unparseable is never newer. */
export function isNewer(candidate: string, running: string): boolean {
  const a = parse(candidate);
  const b = parse(running);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

export type SelfUpdatePlan =
  | { kind: 'current' }
  | { kind: 'install'; to: string }
  | { kind: 'manual'; to: string; why: string }
  | { kind: 'rejected'; to: string };

/** What to do about a mirrored release. Pure, so the decisions can be tested. */
export function planSelfUpdate(opts: {
  running: string;
  mirrored: string | null;
  tarballPresent: boolean;
  userUnit: boolean;
  /** A release the installer put back because its app did not open (rejected-release.json). */
  rejected?: string | null;
}): SelfUpdatePlan {
  const { running, mirrored } = opts;
  if (!mirrored || !isNewer(mirrored, running)) return { kind: 'current' };
  if (opts.rejected === mirrored) return { kind: 'rejected', to: mirrored };
  if (!opts.tarballPresent) {
    return { kind: 'manual', to: mirrored, why: 'the mirrored release carries no server tarball' };
  }
  if (!opts.userUnit) {
    return {
      kind: 'manual',
      to: mirrored,
      why: 'this server is not a systemd user unit, so it cannot restart itself into a new release',
    };
  }
  return { kind: 'install', to: mirrored };
}

export interface SelfUpdaterOptions {
  home: string;
  downloadsDir: string;
  running: string;
  /** True while something a restart would cut off is happening (a voice call). The install waits for the next check. */
  busy?: () => boolean;
  log: (msg: string) => void;
  /** For what needs attention: a deferral that has gone on too long, an install that failed. */
  logError: (msg: string) => void;
  now?: () => number;
  /**
   * The progress of a migration this server reports on its own /api/healthz, or null when it is not migrating.
   * An install restarts the server, which throws away a migration that is getting somewhere, so one that is
   * advancing is waited for; one that stands still for `MIGRATION_STALL_MS` is not.
   */
  migrating?: () => Promise<string | null>;
  /** Starts the installer as the transient unit `unit`. Replaced in tests. */
  launch?: (installer: string, home: string, unit: string) => Promise<void>;
}

const execFileAsync = promisify(execFile);

// Everything here runs while the server is serving: the unpacked release is
// hundreds of megabytes, so removing, unpacking and launching it never block
// the event loop.
async function launchWithSystemd(installer: string, home: string, unit: string): Promise<void> {
  // Resolves once the unit has started; the install itself carries on in it.
  // PATH carried across: the installer writes it into the unit, and finds node on it.
  await execFileAsync('systemd-run', [
    '--user',
    '--collect',
    '--quiet',
    `--unit=${unit}`,
    `--setenv=PATH=${process.env.PATH ?? ''}`,
    installer,
    '--home',
    home,
  ]);
}

/** Under systemd, as the user unit the installer writes? */
function runsAsUserUnit(): boolean {
  const unitDir = join(
    process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'),
    'systemd',
    'user',
  );
  return Boolean(process.env.INVOCATION_ID) && existsSync(join(unitDir, 'patch-server.service'));
}

/**
 * The release the installer rolled back because the app did not open on an
 * entrance. A newer release is a different version and is tried as normal.
 */
function readRejected(
  home: string,
  logError: (m: string) => void,
): { release: string; reason: string; at: string } | null {
  const file = join(home, 'rejected-release.json');
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as {
      release?: unknown;
      reason?: unknown;
      at?: unknown;
    };
    if (typeof j.release !== 'string') throw new Error('no release field');
    return { release: j.release, reason: String(j.reason ?? ''), at: String(j.at ?? '') };
  } catch (err: unknown) {
    logError(
      `self-update: ${file} is unreadable (${err instanceof Error ? err.message : String(err)}); delete it`,
    );
    return null;
  }
}

/** One check: called after every mirror tick. A check while an install is starting does nothing. */
export function createSelfUpdater(opts: SelfUpdaterOptions): () => Promise<void> {
  const now = opts.now ?? Date.now;
  const launch = opts.launch ?? launchWithSystemd;
  const attempted = new Map<string, number>();
  const told = new Set<string>();
  // Per release waiting on a call: when it first waited, and when it was last said.
  const deferred = new Map<string, { since: number; alertedAt: number }>();
  const tarball = join(opts.downloadsDir, 'server-release', 'patch-server.tar.gz');

  const rejectedAlertedAt = new Map<string, number>();
  let starting = false;
  let migrationToken: string | null = null;
  let migrationChangedAt = 0;

  return async () => {
    if (starting) return;
    const mirrored = readMirrorState(opts.downloadsDir, opts.log)?.version ?? null;
    const rejected = readRejected(opts.home, opts.logError);
    const plan = planSelfUpdate({
      running: opts.running,
      mirrored,
      tarballPresent: existsSync(tarball),
      userUnit: runsAsUserUnit(),
      rejected: rejected?.release ?? null,
    });
    if (plan.kind === 'current') return;
    if (plan.kind === 'rejected') {
      const last = rejectedAlertedAt.get(plan.to);
      if (last === undefined || now() - last >= DEFER_ALERT_EVERY_MS) {
        rejectedAlertedAt.set(plan.to, now());
        opts.logError(
          `self-update: release ${plan.to} is NOT installed — it was rolled back at ${rejected?.at} because ${rejected?.reason}. ` +
            `Running ${opts.running}. A newer release is installed as normal; to retry this one, delete ${join(opts.home, 'rejected-release.json')}.`,
        );
      }
      return;
    }
    if (plan.kind === 'install' && opts.busy?.()) {
      const wait = deferred.get(plan.to);
      if (!wait) {
        deferred.set(plan.to, { since: now(), alertedAt: now() });
        opts.log(`self-update: release ${plan.to} waits for the voice call in progress to end`);
      } else if (now() - wait.alertedAt >= DEFER_ALERT_EVERY_MS) {
        wait.alertedAt = now();
        opts.logError(
          `self-update FAILING TO PROCEED: release ${plan.to} has waited ${Math.round((now() - wait.since) / 60_000)} min for a voice call to end; it installs when the last call ends`,
        );
      }
      return;
    }
    if (plan.kind === 'install' && opts.migrating) {
      const token = await opts.migrating();
      if (token === null) {
        migrationToken = null;
      } else {
        if (token !== migrationToken) {
          migrationToken = token;
          migrationChangedAt = now();
        }
        if (now() - migrationChangedAt < MIGRATION_STALL_MS) {
          opts.log(
            `self-update: release ${plan.to} waits for this server's migration to finish (${token})`,
          );
          return;
        }
        opts.logError(
          `self-update: this server's migration has made no progress for ${Math.round(MIGRATION_STALL_MS / 60_000)} min (${token}); installing ${plan.to} anyway`,
        );
      }
    }
    deferred.delete(plan.to);
    if (plan.kind === 'manual') {
      if (told.has(plan.to)) return;
      told.add(plan.to);
      opts.log(
        `self-update: release ${plan.to} is mirrored but not installed — ${plan.why}. ` +
          `Install it with: tar -xzf ${tarball} -C /tmp && /tmp/patch-server-${plan.to}/install --home ${opts.home}`,
      );
      return;
    }
    const last = attempted.get(plan.to);
    if (last !== undefined && now() - last < RETRY_AFTER_MS) return;
    attempted.set(plan.to, now());

    const updates = join(opts.home, 'updates');
    starting = true;
    try {
      await rm(updates, { recursive: true, force: true });
      await mkdir(updates, { recursive: true });
      await execFileAsync('tar', ['-xzf', tarball, '-C', updates]);
      const dirs = await readdir(updates);
      if (dirs.length !== 1)
        throw new Error(`expected one release in the tarball, found ${dirs.length}`);
      const installer = join(updates, dirs[0]!, 'install');
      if (!existsSync(installer)) throw new Error(`${installer} is missing`);
      const unit = `patch-server-update-${plan.to.replace(/\./g, '-')}-${now()}`;
      await launch(installer, opts.home, unit);
      opts.log(
        `self-update: installing release ${plan.to} over ${opts.running}; ` +
          `progress in: journalctl --user -u ${unit}`,
      );
    } catch (err: unknown) {
      opts.logError(
        `self-update FAILED to start installing ${plan.to}: ` +
          `${err instanceof Error ? err.message : String(err)} (tries again in ${RETRY_AFTER_MS / 60_000} min)`,
      );
    } finally {
      starting = false;
    }
  };
}
