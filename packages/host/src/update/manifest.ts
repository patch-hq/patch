// Asking the server whether a newer build is published for this host.
//
// The server is the single channel a host gets its host from: the same manifest that feeds
// a brand-new install feeds every existing host's update, so publishing a build is what
// makes both see it.

import { fetchBounded, UPDATE_STEP_TIMEOUT_MS } from './fetch.js';

export interface ManifestArtifact {
  target: string;
  file: string;
  bytes: number;
  sha256: string;
  sig: string;
  /** The voice component for this target (components.ts): its own tarball, same project signature. */
  voice?: { file: string; bytes: number; sha256: string; sig: string };
}

export interface HostManifest {
  version: string;
  gitSha: string;
  builtAt: string;
  signingPublicKey: string;
  artifacts: ManifestArtifact[];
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
  /** The manifest, when a build is available: what to download is read from it, not asked for again. */
  manifest?: HostManifest;
  /** Why no update is available / why the check could not be made. */
  reason: string;
  /** The check could not be made at all (as against: made, and nothing newer). */
  failed?: boolean;
}

/** Compare dotted numeric versions; null when either side is not comparable. */
export function compareVersions(a: string, b: string): number | null {
  const pa = /^(\d+)\.(\d+)\.(\d+)/.exec(a);
  const pb = /^(\d+)\.(\d+)\.(\d+)/.exec(b);
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i += 1) {
    const x = Number(pa[i]);
    const y = Number(pb[i]);
    if (x !== y) return x - y;
  }
  return 0;
}

/**
 * Is a newer build published for THIS host's os/arch? A host that is not running from a
 * built artifact has no target to match and no version to compare, so it reports "no
 * update" with that as the stated reason — never a silent false.
 */
export async function checkForUpdate(opts: {
  serverUrl: string;
  currentVersion: string;
  target: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<UpdateCheck> {
  if (!opts.target) {
    return {
      available: false,
      version: null,
      reason: 'this host is not running from a built artifact, so it has no update target',
    };
  }
  const f = opts.fetchImpl ?? fetch;
  let manifest: HostManifest;
  try {
    const res = await fetchBounded(
      f,
      `${opts.serverUrl.replace(/\/+$/, '')}/api/host/host-latest.json`,
      opts.timeoutMs ?? UPDATE_STEP_TIMEOUT_MS,
    );
    if (!res.ok) {
      return {
        available: false,
        version: null,
        failed: true,
        reason: `the server has published no host manifest (HTTP ${res.status})`,
      };
    }
    manifest = (await res.json()) as HostManifest;
  } catch (err) {
    return {
      available: false,
      version: null,
      failed: true,
      reason: `could not reach the update channel: ${(err as Error).message}`,
    };
  }
  const artifact = manifest.artifacts?.find((a) => a.target === opts.target);
  if (!artifact) {
    const newer = compareVersions(manifest.version ?? '', opts.currentVersion);
    return {
      available: false,
      version: manifest.version ?? null,
      reason: `the published build has no artifact for ${opts.target}`,
      ...(newer !== null && newer > 0 ? { awaitingArtifact: true } : {}),
    };
  }
  const cmp = compareVersions(manifest.version, opts.currentVersion);
  if (cmp === null) {
    return {
      available: false,
      version: manifest.version,
      reason: `cannot compare published ${manifest.version} with running ${opts.currentVersion}`,
    };
  }
  if (cmp <= 0) {
    return {
      available: false,
      version: manifest.version,
      reason: `running ${opts.currentVersion}; published ${manifest.version} is not newer`,
    };
  }
  return {
    available: true,
    version: manifest.version,
    manifest,
    reason: 'a newer build is published',
  };
}
