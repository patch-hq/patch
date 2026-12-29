// Asking the server what release it publishes and whether it is a newer build for this host.
//
// The server is the single channel a host gets its host from, and it is not trusted: the
// release it serves is read only through `verifyRelease`, against the project key this
// build carries.

import {
  RELEASE_MANIFEST,
  RELEASE_SIGNATURE,
  ReleaseRefused,
  checkReleaseIsNewer,
  compareVersions,
  verifyRelease,
  type ReleaseHost,
  type ReleaseManifest,
} from '@patch/auth';
import { bounded, UPDATE_STEP_TIMEOUT_MS } from './fetch.js';

export interface ReleaseSource {
  serverUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** The key a release must be signed by. Tests sign with their own; nothing else sets it. */
  releasePublicKey?: string;
}

/** A release's manifest and the signature over it, as served. */
interface SignedManifest {
  manifest: Buffer;
  signature: Buffer;
}

/** A verified release newer than the running build, and this host's build in it. */
export interface AvailableRelease {
  manifest: ReleaseManifest;
  host: ReleaseHost;
}

export interface UpdateCheck {
  available: boolean;
  /** The published version, when one could be read. Null when unknown. */
  version: string | null;
  /**
   * A NEWER version is published but has no artifact for this target yet. A deploy
   * publishes linux-x64 first and the Mac build a minute or so later, so this is
   * usually transient.
   */
  awaitingArtifact?: boolean;
  /** What to download, when a build is available. */
  release?: AvailableRelease & { signed: SignedManifest };
  /** Why no update is available / why the check could not be made. */
  reason: string;
  /**
   * The check gave no answer about what is published. `unreachable`: the server did not
   * respond, so nothing is known. `refused`: it responded, and what it serves is not a
   * release signed by the project key.
   */
  failed?: 'unreachable' | 'refused';
}

async function fetchSigned(source: ReleaseSource): Promise<SignedManifest> {
  const get = async (name: string): Promise<Buffer> => {
    const url = `${source.serverUrl.replace(/\/+$/, '')}/api/host/${name}`;
    const res = await bounded(source.timeoutMs ?? UPDATE_STEP_TIMEOUT_MS, url, (signal) =>
      (source.fetchImpl ?? fetch)(url, { signal }),
    );
    if (!res.ok) {
      throw new ReleaseRefused(
        `the server did not give ${name} (HTTP ${res.status}), so there is no signed release to install`,
      );
    }
    return Buffer.from(await res.arrayBuffer());
  };
  return { manifest: await get(RELEASE_MANIFEST), signature: await get(RELEASE_SIGNATURE) };
}

const verified = (signed: SignedManifest, source: ReleaseSource): ReleaseManifest =>
  verifyRelease(signed.manifest, signed.signature.toString('utf8'), source.releasePublicKey);

/**
 * The release the server publishes, for installing something other than this host from it.
 * Throws ReleaseRefused when it serves none that verifies, or one older than this host's `version`.
 */
export async function fetchRelease(
  source: ReleaseSource & { version: string },
): Promise<ReleaseManifest> {
  const manifest = verified(await fetchSigned(source), source);
  const age = compareVersions(manifest.version, source.version);
  if (age === null || age < 0) {
    throw new ReleaseRefused(
      `release ${manifest.version} is older than this host's ${source.version}: refusing it`,
    );
  }
  return manifest;
}

/**
 * Is a newer build published for THIS host's os/arch? A host that is not running from a
 * built artifact has no target to match and no version to compare, so it reports "no
 * update" with that as the stated reason — never a silent false.
 */
export async function checkForUpdate(
  opts: ReleaseSource & { currentVersion: string; target: string | undefined },
): Promise<UpdateCheck> {
  if (!opts.target) {
    return {
      available: false,
      version: null,
      reason: 'this host is not running from a built artifact, so it has no update target',
    };
  }
  let signed: SignedManifest;
  let manifest: ReleaseManifest;
  try {
    signed = await fetchSigned(opts);
    manifest = verified(signed, opts);
  } catch (err) {
    return err instanceof ReleaseRefused
      ? { available: false, version: null, failed: 'refused', reason: err.message }
      : {
          available: false,
          version: null,
          failed: 'unreachable',
          reason: `could not reach the update channel: ${(err as Error).message}`,
        };
  }
  const { version } = manifest;
  try {
    checkReleaseIsNewer(manifest, opts.currentVersion);
  } catch (err) {
    if (!(err instanceof ReleaseRefused)) throw err;
    return { available: false, version, reason: err.message };
  }
  const host = manifest.hosts.find((h) => h.target === opts.target);
  if (!host) {
    return {
      available: false,
      version,
      awaitingArtifact: true,
      reason: `release ${version} has no artifact for ${opts.target}`,
    };
  }
  return {
    available: true,
    version,
    release: { manifest, host, signed },
    reason: 'a newer build is published',
  };
}
