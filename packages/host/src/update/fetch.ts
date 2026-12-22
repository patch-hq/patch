// Getting a file of a verified release onto disk and proving it is the one the release
// names: bounded network steps, a streamed sha256 checked against the signed manifest, and
// unpacking into a work folder.
//
// What this module will NOT do: leave on disk, or unpack, a file whose sha256 is not the
// one the signed manifest gives for its name.

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { ReleaseRefused, checkReleaseFile, type ReleaseManifest } from '@patch/auth';
import type { AvailableRelease } from './manifest.js';

const execFileAsync = promisify(execFile);

/** How long any single network step of an update may take. */
export const UPDATE_STEP_TIMEOUT_MS = 2 * 60_000;

/** Run a network step under a signal that aborts after `ms`; an abort rejects with a message naming `what`. */
export async function bounded<T>(
  ms: number,
  what: string,
  step: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  try {
    return await step(AbortSignal.timeout(ms));
  } catch (err) {
    if ((err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError') {
      throw new Error(`timed out after ${Math.round(ms / 1000)}s waiting for ${what}`);
    }
    throw err;
  }
}

/** Why a build could not be fetched, as the code the update record keeps. */
export class FetchError extends Error {
  constructor(
    readonly code: 'network' | 'timeout' | 'disk' | 'signature' | 'artifact-pending',
    message: string,
  ) {
    super(message);
    this.name = 'FetchError';
  }
}

function classify(err: unknown): FetchError {
  if (err instanceof FetchError) return err;
  const message = (err as Error).message;
  if (err instanceof ReleaseRefused) return new FetchError('signature', message);
  if (/ENOSPC|No space left/i.test(message)) return new FetchError('disk', message);
  if (/timed out/i.test(message)) return new FetchError('timeout', message);
  return new FetchError('network', message);
}

/**
 * Stream the release's file `name` into `dir` and return what arrived. Throws ReleaseRefused,
 * leaving nothing behind, unless its bytes are the ones the signed manifest names.
 */
export async function downloadReleaseFile(opts: {
  serverUrl: string;
  manifest: ReleaseManifest;
  name: string;
  dir: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  onBytes?: (received: number) => void;
}): Promise<{ path: string; bytes: number; sha256: string }> {
  const { manifest, name } = opts;
  const res = await (opts.fetchImpl ?? fetch)(
    `${opts.serverUrl.replace(/\/+$/, '')}/api/host/${name}`,
    { signal: opts.signal, headers: { 'accept-encoding': 'identity' } },
  );
  if (!res.ok || res.body === null) {
    throw new Error(`could not download ${name}: HTTP ${res.status}`);
  }
  mkdirSync(opts.dir, { recursive: true });
  const path = join(opts.dir, name);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    await pipeline(
      Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          bytes += chunk.length;
          opts.onBytes?.(bytes);
          yield chunk;
        }
      },
      createWriteStream(path),
      { signal: opts.signal },
    );
    const sha256 = hash.digest('hex');
    checkReleaseFile(manifest, name, sha256);
    return { path, bytes, sha256 };
  } catch (err) {
    rmSync(path, { force: true });
    throw err;
  }
}

/**
 * Download this host's build of `release`, check it against the signed manifest, and unpack
 * it into `work`. Returns the unpacked build's folder. `onVerify` is told when the download
 * has been checked and unpacking begins.
 */
export async function fetchBuild(opts: {
  serverUrl: string;
  release: AvailableRelease;
  work: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onVerify?: () => void;
}): Promise<string> {
  const { work } = opts;
  const { manifest, host } = opts.release;
  const stepMs = opts.timeoutMs ?? UPDATE_STEP_TIMEOUT_MS;
  try {
    const { path: tar } = await bounded(stepMs, host.file, (signal) =>
      downloadReleaseFile({
        serverUrl: opts.serverUrl,
        manifest,
        name: host.file,
        dir: work,
        signal,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      }),
    );
    opts.onVerify?.();
    await execFileAsync('tar', ['-xzf', tar, '-C', work], { timeout: stepMs });
    rmSync(tar);
    // The tarball holds one top-level directory named for the build.
    const extracted = join(work, host.file.replace(/\.tar\.gz$/, ''));
    const installer = join(extracted, 'install');
    if (!existsSync(installer)) {
      throw new FetchError(
        'network',
        `the downloaded artifact carries no installer at ${installer}`,
      );
    }
    chmodSync(installer, 0o755);
    const node = join(extracted, 'node');
    if (existsSync(node)) chmodSync(node, 0o755);
    return extracted;
  } catch (err) {
    throw classify(err);
  }
}
