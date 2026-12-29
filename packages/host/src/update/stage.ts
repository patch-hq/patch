// Staging a release ahead of the server's restart into it, so the host can install it the
// moment the server goes down (spec/11 § Updates in lockstep).
//
// What is kept is the release as the server served it: the signed manifest and this host's
// tarball. Installing reads them through the same checks as a download, so nothing that
// happened to the folder in between is trusted.

import { createReadStream, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { RELEASE_MANIFEST, RELEASE_SIGNATURE, compareVersions } from '@patch/auth';
import { UPDATE_STEP_TIMEOUT_MS, bounded, downloadReleaseFile } from './fetch.js';
import { checkForUpdate, type ReleaseSource } from './manifest.js';

const stagedRoot = (patchHome: string): string => join(patchHome, 'staged');
/** The signature is written last, so a folder with one is whole. */
const isWhole = (dir: string): boolean => existsSync(join(dir, RELEASE_SIGNATURE));

/** The release staged for `version`, read as a server would serve it, or null when there is none. The server names `version`, so it only selects from what is here. */
export function stagedRelease(patchHome: string, version: string): ReleaseSource | null {
  const root = stagedRoot(patchHome);
  if (!existsSync(root) || !readdirSync(root).includes(version)) return null;
  const dir = join(root, version);
  if (!isWhole(dir)) return null;
  const fromDisk = async (url: string): Promise<Response> => {
    const path = join(dir, url.slice(url.lastIndexOf('/') + 1));
    if (!existsSync(path)) return new Response(null, { status: 404 });
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream);
  };
  return { serverUrl: 'staged:', fetchImpl: fromDisk as typeof fetch };
}

export function dropStaged(patchHome: string): void {
  rmSync(stagedRoot(patchHome), { recursive: true, force: true });
}

/** Remove staged releases at or below the running version (and any half-written one). */
export function pruneStaged(patchHome: string, running: string): void {
  const root = stagedRoot(patchHome);
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const cmp = compareVersions(name, running);
    if (cmp === null || cmp <= 0 || !isWhole(join(root, name))) {
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}

/**
 * Download and verify `version` and keep it for the server's restart into it. Installs nothing. Refuses when the server's published build is
 * not that version: a stale instruction must not stage the wrong build. Any other staged
 * build is dropped.
 */
export async function stageUpdate(
  opts: ReleaseSource & {
    currentVersion: string;
    target: string | undefined;
    patchHome: string;
    version: string;
  },
): Promise<{ staged: boolean; message: string }> {
  if (stagedRelease(opts.patchHome, opts.version)) {
    return { staged: true, message: `${opts.version} is already staged` };
  }
  dropStaged(opts.patchHome);
  try {
    const check = await checkForUpdate(opts);
    if (!check.release) throw new Error(check.reason);
    if (check.version !== opts.version) {
      throw new Error(`the server publishes ${check.version}, not ${opts.version}`);
    }
    const { manifest, host, signed } = check.release;
    const dir = join(stagedRoot(opts.patchHome), manifest.version);
    await bounded(opts.timeoutMs ?? UPDATE_STEP_TIMEOUT_MS, host.file, (signal) =>
      downloadReleaseFile({
        serverUrl: opts.serverUrl,
        manifest,
        name: host.file,
        dir,
        signal,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      }),
    );
    writeFileSync(join(dir, RELEASE_MANIFEST), signed.manifest);
    writeFileSync(join(dir, RELEASE_SIGNATURE), signed.signature);
    return { staged: true, message: `staged ${opts.version}` };
  } catch (err) {
    dropStaged(opts.patchHome);
    return {
      staged: false,
      message: `staging ${opts.version} failed: ${(err as Error).message}`,
    };
  }
}
