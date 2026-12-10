// Staging a build ahead of the server's restart into it, so the host can swap to it the
// moment the server is back (spec/11 § Updates in lockstep).

import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchBuild, redactToken } from './fetch.js';
import { checkForUpdate, compareVersions } from './manifest.js';

const STAGED_READY = '.staged-ready';
const stagedRoot = (patchHome: string): string => join(patchHome, 'staged');

/** The unpacked, verified build staged for `version`, or null when there is none. */
export function stagedBuild(patchHome: string, version: string): string | null {
  const dir = join(stagedRoot(patchHome), version);
  if (!existsSync(join(dir, STAGED_READY))) return null;
  const sub = readdirSync(dir).find((n) => n !== STAGED_READY);
  return sub && existsSync(join(dir, sub, 'install')) ? join(dir, sub) : null;
}

/** Remove staged builds at or below the running version (and any half-written one). */
export function pruneStaged(patchHome: string, running: string): void {
  const root = stagedRoot(patchHome);
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const cmp = compareVersions(name, running);
    if (cmp === null || cmp <= 0 || !existsSync(join(root, name, STAGED_READY))) {
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}

/**
 * Download and verify `version` and keep it for the server's restart into it. Installs nothing. Refuses when the server's published build is
 * not that version: a stale instruction must not stage the wrong build. Any other staged
 * build is dropped.
 */
export async function stageUpdate(opts: {
  serverUrl: string;
  internalToken: string;
  currentVersion: string;
  target: string | undefined;
  patchHome: string;
  version: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ staged: boolean; message: string }> {
  if (stagedBuild(opts.patchHome, opts.version)) {
    return { staged: true, message: `${opts.version} is already staged` };
  }
  const dir = join(stagedRoot(opts.patchHome), opts.version);
  rmSync(stagedRoot(opts.patchHome), { recursive: true, force: true });
  try {
    const check = await checkForUpdate(opts);
    if (!check.available || !check.manifest) throw new Error(check.reason);
    if (check.manifest.version !== opts.version) {
      throw new Error(`the server publishes ${check.manifest.version}, not ${opts.version}`);
    }
    const artifact = check.manifest.artifacts.find((a) => a.target === opts.target);
    if (!artifact) throw new Error(`no artifact for ${opts.target}`);
    await fetchBuild({
      serverUrl: opts.serverUrl,
      manifest: check.manifest,
      artifact,
      work: dir,
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    writeFileSync(join(dir, STAGED_READY), `${opts.version}\n`);
    return { staged: true, message: `staged ${opts.version}` };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    return {
      staged: false,
      message: `staging ${opts.version} failed: ${redactToken((err as Error).message, opts.internalToken)}`,
    };
  }
}
