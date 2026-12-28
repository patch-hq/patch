// The server updating itself to the release its channel mirrored.
//
// The release mirror (release-mirror.ts) brings each new release into
// downloads/, the server's own included (downloads/server-release/). When that
// release is newer than the one running, this installs it: the release's own
// installer, unpacked under <home>/updates/, does what it does for a person at a
// shell — copies the release in, swaps `current`, restarts the unit and waits
// for /api/healthz to report the new commit.
//
// What is installed is decided by the signed manifest in downloads/ alone: its
// signature is checked on every read, and the tarball is unpacked only once it
// hashes to what that manifest says. A tarball no signed manifest names is
// never installed, whoever put it there.
//
// The installer restarts this process, so it cannot run inside it: systemd
// would stop it with the rest of the unit halfway through. It runs as a
// transient unit of its own (`systemd-run --user --wait`), its output appended
// to <home>/logs/update.log. A release that cannot run here is refused before
// the installer switches anything, so this server is still alive to be told:
// `--wait` returns the installer's exit status and the log says why. A
// successful install restarts this process, and the wait ends with it: an error is
// that restart, not a failure, when `current` already names the new release.
//
// Only a server installed as a user unit can do that for itself. Anything else
// (a system unit, which needs root to install; Docker; no systemd) is told
// plainly, once per release, what to run instead. NO FALLBACK: a release that
// fails is recorded (UpdateControl.failRelease), said loudly, and not tried
// again until a newer one arrives, the server restarts, or "Update everything".

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkReleaseFile, compareVersions, RELEASE_PUBLIC_KEY } from '@patch/auth';
import type { ReleaseManifest } from '@patch/auth';
import { RELEASE_REPO } from './release-channel.js';
import { readServedRelease, sha256File } from './release-mirror.js';
import type { UpdateControl } from './update-control.js';

/**
 * The version an installed server is about to restart into: the installer swaps
 * `<home>/current` before it restarts the unit. Null when that is the release already
 * running or this is not an installed server. An unreadable build-info.json throws.
 */
export function readRestartTarget(
  home: string | undefined,
  running: string | undefined,
): string | null {
  if (!home) return null;
  let raw: string;
  try {
    raw = readFileSync(join(home, 'current', 'build-info.json'), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const version = (JSON.parse(raw) as { version?: unknown }).version;
  if (typeof version !== 'string' || version === '') {
    throw new Error(`${home}/current/build-info.json has no version`);
  }
  return version === running ? null : version;
}

const SERVER_TARBALL = 'patch-server.tar.gz';

/** How often a deferral that is still going is logged as an error, so a stuck update is never quiet. */
export const DEFER_ALERT_EVERY_MS = 30 * 60 * 1000;

export type SelfUpdatePlan =
  | { kind: 'current' }
  | { kind: 'install'; to: string }
  | { kind: 'manual'; to: string; why: string };

/** What to do about a mirrored release. Pure, so the decisions can be tested. */
export function planSelfUpdate(opts: {
  running: string;
  /** The signed version of the mirrored release; a running version it cannot be compared with is never updated. */
  mirrored: string | null;
  tarballPresent: boolean;
  userUnit: boolean;
}): SelfUpdatePlan {
  const { running, mirrored } = opts;
  if (!mirrored || (compareVersions(mirrored, running) ?? 0) <= 0) return { kind: 'current' };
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
  /** Where a failed release is held, and what lets it be tried again. */
  control: Pick<UpdateControl, 'failedRelease' | 'failRelease' | 'updateAllRequestedAt'>;
  /** Runs the installer as the transient unit `unit`: resolves when it exits 0, rejects with why not. Replaced in tests. */
  launch?: (installer: string, home: string, unit: string) => Promise<void>;
  /** The key releases must be signed with; the project's by default. Replaced in tests. */
  publicKey?: string;
}

const execFileAsync = promisify(execFile);

/**
 * Verify, then unpack: the one step between the mirrored files and anything that runs. The tarball must
 * be the file the signed release names, and what it unpacks to must be that release. Returns the
 * installer's path.
 */
async function unpackVerified(
  tarball: string,
  into: string,
  release: ReleaseManifest,
): Promise<string> {
  checkReleaseFile(release, SERVER_TARBALL, await sha256File(tarball));
  await rm(into, { recursive: true, force: true });
  await mkdir(into, { recursive: true });
  await execFileAsync('tar', ['-xzf', tarball, '-C', into]);
  const dirs = await readdir(into);
  if (dirs.length !== 1)
    throw new Error(`expected one release in the tarball, found ${dirs.length}`);
  const unpacked = join(into, dirs[0]!);
  const built = (
    JSON.parse(await readFile(join(unpacked, 'build-info.json'), 'utf8')) as { version?: unknown }
  ).version;
  if (built !== release.version)
    throw new Error(`the mirrored release is ${String(built)}, not ${release.version}`);
  return join(unpacked, 'install');
}

/** What the installer said last, in one line: only its own `install:` lines pass. */
function lastComplaint(output: string): string {
  const said = output
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('install:'))
    .at(-1);
  return said
    ? said
        .replace(/^install:\s*/, '')
        .replace(/\p{Cc}/gu, '')
        .slice(0, 300)
    : 'the installer gave no reason; its output is in the update log';
}

/** What a file gained since it was `from` bytes long; the earlier runs' lines are never read. */
async function readFrom(path: string, from: number): Promise<string> {
  if (!existsSync(path)) return '';
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.max(0, size - from));
    await file.read(buffer, 0, buffer.length, from);
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

// Everything here runs while the server is serving: the unpacked release is
// hundreds of megabytes, so removing, unpacking and launching it never block
// the event loop.
/** A hung installer is stopped after this, so the update fails with a reason instead of running for ever. */
const INSTALL_LIMIT = '20min';

async function launchWithSystemd(installer: string, home: string, unit: string): Promise<void> {
  const log = join(home, 'logs', 'update.log');
  const from = existsSync(log) ? statSync(log).size : 0;
  try {
    // PATH carried across: the installer writes it into the unit, and finds node on it.
    await execFileAsync('systemd-run', [
      '--user',
      '--wait',
      '--collect',
      '--quiet',
      `--unit=${unit}`,
      `--property=RuntimeMaxSec=${INSTALL_LIMIT}`,
      `--property=StandardOutput=append:${log}`,
      `--property=StandardError=append:${log}`,
      `--setenv=PATH=${process.env.PATH ?? ''}`,
      installer,
      '--home',
      home,
    ]);
  } catch (err: unknown) {
    const said = await readFrom(log, from);
    if (said.trim()) throw new Error(lastComplaint(said));
    const why = String((err as { stderr?: unknown }).stderr ?? '')
      .trim()
      .split('\n')[0];
    throw new Error(`systemd-run could not run the installer${why ? `: ${why}` : ''}`);
  }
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

/** One check: called after every mirror tick. A check while an install is starting does nothing. */
export function createSelfUpdater(opts: SelfUpdaterOptions): () => Promise<void> {
  const now = opts.now ?? Date.now;
  const launch = opts.launch ?? launchWithSystemd;
  const told = new Set<string>();
  // Per release waiting on a call: when it first waited, and when it was last said.
  const deferred = new Map<string, { since: number; alertedAt: number }>();
  const publicKey = opts.publicKey ?? RELEASE_PUBLIC_KEY;
  const tarball = join(opts.downloadsDir, 'server-release', SERVER_TARBALL);

  let starting = false;
  // The request a repair of an unrestarted install was last run for.
  let repairedFor: number | null = null;

  const fail = (version: string, said: string): void => {
    // Whatever failed, what is shown and logged is one short line.
    const reason = said.replace(/\p{Cc}/gu, ' ').slice(0, 300);
    opts.control.failRelease({ version, reason, at: new Date(now()).toISOString() });
    opts.logError(
      `self-update FAILED: release ${version} is not running, and this server is still on ${opts.running}: ${reason}. ` +
        'It is not tried again until a newer release is mirrored, the server restarts, or "Update everything" is pressed.',
    );
  };

  return async () => {
    if (starting) return;
    const release = await readServedRelease(opts.downloadsDir, publicKey);
    if (!release) return;
    // A failure is held for the release it happened to: a newer one is a fresh try.
    const failed = opts.control.failedRelease();
    if (failed?.version === release.version) return;
    if (failed) opts.control.failRelease(null);
    const plan = planSelfUpdate({
      running: opts.running,
      mirrored: release.version,
      tarballPresent: existsSync(tarball),
      userUnit: runsAsUserUnit(),
    });
    if (plan.kind === 'current') return;
    let repairing: number | null = null;
    if (plan.kind === 'install' && readRestartTarget(opts.home, opts.running) === plan.to) {
      // `current` already names it and this process still runs: the restart never happened. Running the
      // installer again repairs that, but only a person's request is a new attempt, once per request.
      const asked = opts.control.updateAllRequestedAt();
      if (asked === null || asked === repairedFor) {
        fail(plan.to, 'installed, but the server could not be restarted');
        return;
      }
      repairing = asked;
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
    deferred.delete(plan.to);
    if (plan.kind === 'manual') {
      if (told.has(plan.to)) return;
      told.add(plan.to);
      opts.log(
        `self-update: release ${plan.to} is mirrored but not installed — ${plan.why}. ` +
          `Install it with: sh ${opts.home}/current/install-server.sh --home ${opts.home} ` +
          `--release-url https://github.com/${RELEASE_REPO}/releases/download/${release.channel === 'stable' ? 'v' : 'dev-'}${plan.to}/${SERVER_TARBALL} ` +
          'and --no-https (as root, for a system service) or --user-mode (as the user it runs as)',
      );
      return;
    }
    const updates = join(opts.home, 'updates');
    starting = true;
    try {
      const installer = await unpackVerified(tarball, updates, release);
      const unit = `patch-server-update-${plan.to.replace(/\./g, '-')}-${now()}`;
      opts.log(
        `self-update: installing release ${plan.to} over ${opts.running}; ` +
          `output in ${join(opts.home, 'logs', 'update.log')}`,
      );
      // A request is used up by the launch, not by the check that finds it.
      if (repairing !== null) repairedFor = repairing;
      await launch(installer, opts.home, unit);
    } catch (err: unknown) {
      // The installer refuses before it moves `current` and restarts after, and the restart stops this
      // process and the installer's client with it. So an error with `current` moved is that restart:
      // nothing is recorded, and the mirror has stopped, so no check runs before this process does.
      if (readRestartTarget(opts.home, opts.running) !== plan.to) {
        fail(plan.to, err instanceof Error ? err.message : String(err));
      }
    } finally {
      starting = false;
    }
  };
}
