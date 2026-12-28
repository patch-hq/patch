// Node only. A sandbox on Linux starts with an unprivileged user namespace, and Ubuntu
// (23.10 and later) lets a program make one only when an AppArmor profile grants it. This
// owns those grants, for the host and server installers and for what is said when one is missing.
//
// Imports nothing but Node: CI runs this file as it stands, before anything is built.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Thrown when a sandbox cannot be provisioned. Carries what the user must run. */
export class SandboxProvisionError extends Error {
  readonly remedy: string[];
  constructor(step: string, remedy: string[], detail: string) {
    super(`${step}: ${detail}`);
    this.name = 'SandboxProvisionError';
    this.remedy = remedy;
  }
}

export interface UsernsProfile {
  path: string;
  text: string;
}

/** Grants `userns` to the programs at `attachment` alone; the rest of the machine stays restricted. */
function usernsProfile(name: string, attachment: string): UsernsProfile {
  return {
    path: `/etc/apparmor.d/${name}`,
    text: `abi <abi/4.0>,
include <tunables/global>

profile ${name} ${attachment} flags=(unconfined) {
  userns,
  include if exists <local/${name}>
}
`,
  };
}

export const BWRAP_PROFILE = usernsProfile('bwrap', '/usr/bin/bwrap');

/** The path the kernel sees, for a folder that may not exist yet. */
function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : join(realPath(dirname(path)), basename(path));
}

/**
 * Every Chromium build Playwright keeps in `browsersDir`, so a new version needs no new
 * grant. Named after the folder: a host and a server on one machine may use different ones.
 */
function chromiumProfile(browsersDir: string): UsernsProfile {
  const dir = realPath(resolve(browsersDir));
  const name = `patch-chromium-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
  // Root loads this text, so nothing in the folder's name may read as AppArmor syntax.
  const literal = dir.replace(/[^\w@+./-]+/g, '*');
  return usernsProfile(
    name,
    `${literal}/chromium*/**/{chrome,chrome-headless-shell,headless_shell}`,
  );
}

function grantCommands({ path, text }: UsernsProfile): string[] {
  return [`sudo tee ${path} <<'EOF'\n${text}EOF`, `sudo apparmor_parser -r ${path}`];
}

/** Load the profile now and at every boot, as root or through passwordless sudo. */
export async function grantUserNamespaces(profile: UsernsProfile): Promise<void> {
  // Saved only once it has loaded, so a saved profile is one that works.
  const script = 'printf %s "$1" | apparmor_parser -r && printf %s "$1" > "$2"';
  const args = ['-c', script, 'sh', profile.text, profile.path];
  try {
    if (process.getuid?.() === 0) await run('sh', args, { encoding: 'utf8' });
    else await run('sudo', ['-n', 'sh', ...args], { encoding: 'utf8' });
  } catch (err) {
    const { stderr, message } = err as { stderr?: string; message: string };
    throw new SandboxProvisionError(
      'sandbox user namespaces',
      grantCommands(profile),
      `could not load ${profile.path}: ${stderr?.trim() || message}`,
    );
  }
}

const readIfThere = (path: string): string | undefined =>
  existsSync(path) ? readFileSync(path, 'utf8') : undefined;

const restricted = (): boolean =>
  readIfThere('/proc/sys/kernel/apparmor_restrict_unprivileged_userns')?.trim() === '1';

/**
 * Let the Chromium that Playwright installs for this environment start its sandbox. Needs
 * root only when the grant is missing. Returns what it found, in words.
 */
export async function provisionChromiumSandbox(env: NodeJS.ProcessEnv): Promise<string> {
  if (!restricted()) return 'user namespaces are not restricted by AppArmor';
  const cache = env['XDG_CACHE_HOME'] || join(env['HOME'] || homedir(), '.cache');
  const profile = chromiumProfile(env['PLAYWRIGHT_BROWSERS_PATH'] || join(cache, 'ms-playwright'));
  if (readIfThere(profile.path) !== profile.text) await grantUserNamespaces(profile);
  return `user namespaces granted via ${profile.path}`;
}

/** What Playwright, and Chromium run as root, say when the sandbox cannot start. */
const SANDBOX_REFUSED = /Chromium sandboxing failed!|Running as root without --no-sandbox/;

/** If `err` is the Chromium at `executable` failing to start its sandbox: that, and what to run. */
export function chromiumSandboxRefusal(err: unknown, executable: string): string | undefined {
  if (!(err instanceof Error) || !SANDBOX_REFUSED.test(err.message)) return undefined;
  return `Chromium cannot start its sandbox on this machine, and Patch does not run it without one. ${chromiumRemedy(executable)}`;
}

function chromiumRemedy(executable: string): string {
  if (process.getuid?.() === 0) return 'Run Patch as a user other than root.';
  if (!restricted()) {
    return 'The kernel has to allow unprivileged user namespaces: check `sysctl user.max_user_namespaces kernel.unprivileged_userns_clone`.';
  }
  // <browsers>/chromium-1234/chrome-linux64/chrome
  const browsersDir = executable.replace(/^(.*)\/chromium[^/]*\/.*$/, '$1');
  return [
    'AppArmor has to allow it. Run these as a user with sudo, then try again:',
    ...grantCommands(chromiumProfile(browsersDir)),
  ].join('\n');
}
