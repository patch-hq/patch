// Getting a published build onto disk and proving it is the project's: bounded network
// steps, a digest and an Ed25519 signature check, and unpacking into a work folder.
//
// What this module will NOT do: unpack an artifact whose sha256 does not match the
// manifest, or whose signature does not verify against the manifest's `signingPublicKey`.

import { createHash, verify as cryptoVerify, createPublicKey } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { HostManifest, ManifestArtifact } from './manifest.js';

const execFileAsync = promisify(execFile);

/** How long any single network step of an update may take. */
export const UPDATE_STEP_TIMEOUT_MS = 2 * 60_000;

/** `fetch` that aborts after `ms`; an abort rejects with a message naming the URL. */
export async function fetchBounded(f: typeof fetch, url: string, ms: number): Promise<Response> {
  try {
    return await f(url, { signal: AbortSignal.timeout(ms) });
  } catch (err) {
    if ((err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError') {
      throw new Error(`timed out after ${Math.round(ms / 1000)}s waiting for ${url}`);
    }
    throw err;
  }
}

/**
 * Verify an Ed25519 signature over the artifact's sha256 digest, exactly as
 * `scripts/build-host.mjs` produced it: the signed message is the RAW 32 digest bytes, the
 * signature is base64url, the key is a base64url raw public key. Wrapped into SPKI here
 * because node:crypto has no raw-key verify.
 */
export function verifyArtifactSignature(opts: {
  sha256Hex: string;
  signatureB64Url: string;
  publicKeyB64Url: string;
}): boolean {
  try {
    const raw = Buffer.from(opts.publicKeyB64Url, 'base64url');
    if (raw.length !== 32) return false;
    // SPKI prefix for Ed25519 (RFC 8410).
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
    const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return cryptoVerify(
      null,
      Buffer.from(opts.sha256Hex, 'hex'),
      key,
      Buffer.from(opts.signatureB64Url, 'base64url'),
    );
  } catch {
    return false;
  }
}

/** Never let the server's shared secret travel in an error string: an error from here reaches a surface. */
export function redactToken(text: string, token: string): string {
  return token ? text.split(token).join('<internal-token>') : text;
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
  if (/ENOSPC|No space left/i.test(message)) return new FetchError('disk', message);
  if (/timed out/i.test(message)) return new FetchError('timeout', message);
  return new FetchError('network', message);
}

/**
 * Download `artifact`, check its digest and signature, and unpack it into `work`. Returns
 * the unpacked build's folder. `onVerify` is told when the download is in and the checks begin.
 */
export async function fetchBuild(opts: {
  serverUrl: string;
  manifest: HostManifest;
  artifact: ManifestArtifact;
  work: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onVerify?: () => void;
}): Promise<string> {
  const { artifact, manifest, work } = opts;
  const stepMs = opts.timeoutMs ?? UPDATE_STEP_TIMEOUT_MS;
  try {
    const res = await fetchBounded(
      opts.fetchImpl ?? fetch,
      `${opts.serverUrl.replace(/\/+$/, '')}/api/host/${artifact.file}`,
      stepMs,
    );
    if (!res.ok)
      throw new FetchError('network', `could not download ${artifact.file}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    opts.onVerify?.();
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== artifact.sha256) {
      throw new FetchError(
        'signature',
        `refusing to install ${artifact.file}: sha256 ${digest} does not match the manifest`,
      );
    }
    if (
      !verifyArtifactSignature({
        sha256Hex: digest,
        signatureB64Url: artifact.sig,
        publicKeyB64Url: manifest.signingPublicKey,
      })
    ) {
      throw new FetchError(
        'signature',
        `refusing to install ${artifact.file}: its signature does not verify against the project signing key`,
      );
    }
    mkdirSync(work, { recursive: true });
    const tar = join(work, artifact.file);
    writeFileSync(tar, bytes);
    await execFileAsync('tar', ['-xzf', tar, '-C', work], { timeout: stepMs });
    rmSync(tar);
    // The tarball holds one top-level directory named for the build.
    const extracted = join(work, artifact.file.replace(/\.tar\.gz$/, ''));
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
