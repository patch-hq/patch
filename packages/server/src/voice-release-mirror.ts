// Follows Patch Voice's own releases and mirrors them into the downloads folder.
//
// Patch Voice is a separate app in its own repository (spec/07 § Building and updating it). It is
// signed with the project key, but its release is its own: `voice-release.json` says
// `app: "patch-voice"`, and a Patch release can never be taken for it nor it for a Patch one
// (@patch/auth release.ts). This mirrors what the phone needs to install and update it:
//
//   voice-release.json(.sig)   the signed manifest every file below is checked against
//   voice-latest.json          the sidecar: version, file, runtime, and the repo and tag holding it
//   patch-voice-<V>.apk        the APK
//   voice-mobile-update.json   its signed over-the-air bundle (mobile-updates.ts)
//
// NO FALLBACK: a release that fails any check is an error that is logged and retried next time,
// and the folder is never left half-updated: everything is checked in staging, then moved into
// place, the manifests a client polls last. Nothing of Patch's own release is read or touched.

import {
  checkReleaseFile,
  compareVersions,
  isStableRelease,
  RELEASE_PUBLIC_KEY,
  ReleaseRefused,
  verifyVoiceRelease,
  VOICE_RELEASE_MANIFEST,
  VOICE_RELEASE_SIGNATURE,
  type ReleaseManifest,
} from '@patch/auth';
import { VOICE_RUNTIME_PREFIX } from '@patch/wire';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { githubHeaders, ProblemReporter, RateLimitedError, throwIfRefused } from './github-api.js';
import { VOICE_UPDATE_FILE } from './mobile-updates.js';
import { VOICE_OWN_FILES } from './voice-files.js';
import { VOICE_RELEASE_REPO } from './release-channel.js';
import { newestDevBuild, type Channel, type Release } from './release-mirror.js';

export const VOICE_SIDECAR = 'voice-latest.json';
const STATE_FILE = 'voice-release-mirror.json';

/** The APK of a Voice release: the name is fixed by the version, so the sidecar cannot name another. */
export const voiceApkName = (version: string): string => `patch-voice-app-${version}.apk`;

/** `voice-latest.json`, as Patch Voice's release publishes it. */
export interface VoiceSidecar {
  version: string;
  file: string;
  runtimeVersion: string;
  /** The repository and tag that hold the APK, for a phone that cannot reach this server. */
  repo: string;
  tag: string;
}

export interface VoiceMirrorState {
  tag: string;
  version: string;
  mirroredAt: string;
}

export function readVoiceMirrorState(
  dir: string,
  log: (msg: string) => void = () => {},
): VoiceMirrorState | null {
  const file = join(dir, STATE_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as VoiceMirrorState;
  } catch (err: unknown) {
    // Re-derivable: the next check mirrors the release again.
    log(`voice mirror: ${STATE_FILE} is corrupt (${(err as Error).message}); mirroring again`);
    return null;
  }
}

/**
 * What a release's sidecar and bundle must say for it to be served. Everything is checked against
 * the signed manifest's version and the release's tag, so a file that is correctly signed but is
 * another release's, another app's or for another runtime is refused.
 *
 * The release's own tag is `dev-<version>`, or `v<version>` when it is signed as stable. A stable
 * release is a development build's files published again, so its sidecar and bundle still say the
 * development tag where they were built, and the APK is on both: the sidecar may say either tag of
 * THIS version, and no other.
 */
export function checkVoiceFiles(
  manifest: ReleaseManifest,
  tag: string,
  repo: string,
  sidecar: unknown,
  update: { runtimeVersion?: unknown; version?: unknown },
): VoiceSidecar {
  const s = sidecar as Partial<VoiceSidecar>;
  const refuse = (why: string): never => {
    throw new ReleaseRefused(`Patch Voice release ${tag}: ${why}: refusing it`);
  };
  const own = manifest.channel === 'stable' ? `v${manifest.version}` : `dev-${manifest.version}`;
  if (tag !== own)
    refuse(
      `a ${manifest.channel ?? 'development'} release of ${manifest.version} is tagged ${own}, not ${tag}`,
    );
  if (s.version !== manifest.version)
    refuse(`${VOICE_SIDECAR} says ${String(s.version)}, the signed manifest ${manifest.version}`);
  if (s.file !== voiceApkName(manifest.version))
    refuse(`${VOICE_SIDECAR} names ${String(s.file)}, not ${voiceApkName(manifest.version)}`);
  if (s.repo !== repo) refuse(`${VOICE_SIDECAR} says it is in ${String(s.repo)}`);
  if (s.tag !== `dev-${manifest.version}` && s.tag !== `v${manifest.version}`) {
    refuse(`${VOICE_SIDECAR} says it is ${String(s.tag)}, not a tag of ${manifest.version}`);
  }
  if (typeof s.runtimeVersion !== 'string' || !s.runtimeVersion.startsWith(VOICE_RUNTIME_PREFIX)) {
    refuse(`its runtime ${String(s.runtimeVersion)} does not start with ${VOICE_RUNTIME_PREFIX}`);
  }
  if (update.runtimeVersion !== s.runtimeVersion) {
    refuse(
      `its update bundle is for runtime ${String(update.runtimeVersion)}, the APK's is ${String(s.runtimeVersion)}`,
    );
  }
  if (update.version !== manifest.version)
    refuse(`its update bundle is ${String(update.version)}, not ${manifest.version}`);
  return s as VoiceSidecar;
}

export interface VoiceMirrorOptions {
  channel: Channel;
  downloadsDir: string;
  repo?: string;
  fetchImpl?: typeof fetch;
  log?: (msg: string) => void;
  env?: NodeJS.ProcessEnv;
  publicKey?: string;
  stableKey?: string;
}

/**
 * Check the channel once; mirror its newest Voice release if it verifies and is not yet served.
 * Resolves to the tag now mirrored, or null when there was nothing to do.
 */
export async function mirrorVoiceOnce(opts: VoiceMirrorOptions): Promise<string | null> {
  const f = opts.fetchImpl ?? fetch;
  const log = opts.log ?? (() => {});
  const repo = opts.repo ?? VOICE_RELEASE_REPO;
  const stable = opts.channel === 'stable';
  const listRes = await f(
    `https://api.github.com/repos/${repo}/releases${stable ? '/latest' : '?per_page=30'}`,
    { headers: githubHeaders({}, opts.env), signal: AbortSignal.timeout(60_000) },
  );
  if (listRes.status === 404) {
    log(`voice mirror: ${repo} has no published releases`);
    return null;
  }
  await throwIfRefused(listRes, `listing ${repo} releases`, opts.env);
  const list = [(await listRes.json()) as Release | Release[]].flat();
  const release = stable ? list[0] : newestDevBuild(list);
  if (!release) {
    log(`voice mirror: ${repo} has no ${opts.channel} release yet`);
    return null;
  }
  const served = readVoiceMirrorState(opts.downloadsDir, log);
  if (served?.tag === release.tag_name && existsSync(join(opts.downloadsDir, VOICE_SIDECAR))) {
    return null;
  }
  const assets = new Map(release.assets.map((a) => [a.name, a]));
  const get = async (name: string): Promise<Response> => {
    const a = assets.get(name);
    if (!a)
      throw new ReleaseRefused(
        `Patch Voice release ${release.tag_name} has no ${name}: refusing it`,
      );
    const res = await f(a.browser_download_url, {
      headers: { accept: 'application/octet-stream', 'user-agent': 'patch-server' },
      redirect: 'follow',
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) throw new Error(`${a.browser_download_url} answered ${res.status}`);
    return res;
  };

  const manifestBytes = Buffer.from(await (await get(VOICE_RELEASE_MANIFEST)).arrayBuffer());
  const signature = await (await get(VOICE_RELEASE_SIGNATURE)).text();
  const manifest = verifyVoiceRelease(
    manifestBytes,
    signature,
    opts.publicKey ?? RELEASE_PUBLIC_KEY,
  );
  if (stable && !isStableRelease(manifest, manifestBytes, signature, opts.stableKey)) {
    throw new ReleaseRefused(
      `Patch Voice release ${release.tag_name} is not signed as stable: refusing it`,
    );
  }
  if (served) {
    const cmp = compareVersions(manifest.version, served.version);
    if (cmp === null || cmp < 0) {
      throw new ReleaseRefused(
        `Patch Voice release ${release.tag_name} is signed as ${manifest.version}, ` +
          `${cmp === null ? 'which cannot be compared with' : 'older than'} the ${served.version} already served: refusing it`,
      );
    }
  }

  const apk = voiceApkName(manifest.version);
  const staging = join(opts.downloadsDir, `.voice-${release.tag_name.replace(/[^\w.-]/g, '_')}`);
  await mkdir(opts.downloadsDir, { recursive: true });
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging);
  try {
    // Small files are read whole and held to the signed digest; the APK is streamed and hashed.
    const small = async (name: string): Promise<Buffer> => {
      const bytes = Buffer.from(await (await get(name)).arrayBuffer());
      checkReleaseFile(manifest, name, createHash('sha256').update(bytes).digest('hex'));
      await writeFile(join(staging, name), bytes);
      return bytes;
    };
    const sidecarBytes = await small(VOICE_SIDECAR);
    const updateBytes = await small(VOICE_UPDATE_FILE);
    checkVoiceFiles(
      manifest,
      release.tag_name,
      repo,
      JSON.parse(sidecarBytes.toString('utf8')),
      JSON.parse(updateBytes.toString('utf8')),
    );
    const body = (await get(apk)).body;
    if (!body) throw new Error(`Patch Voice release ${release.tag_name}: ${apk} has no body`);
    const hash = createHash('sha256');
    await pipeline(
      Readable.fromWeb(body as WebReadableStream<Uint8Array>),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(join(staging, apk)),
    );
    checkReleaseFile(manifest, apk, hash.digest('hex'));
    await writeFile(join(staging, VOICE_RELEASE_MANIFEST), manifestBytes);
    await writeFile(join(staging, VOICE_RELEASE_SIGNATURE), signature);

    // Into place: the APK first, then what clients poll. Only names that are Voice's own.
    const placed = [
      apk,
      VOICE_RELEASE_MANIFEST,
      VOICE_RELEASE_SIGNATURE,
      VOICE_UPDATE_FILE,
      VOICE_SIDECAR,
    ];
    for (const n of placed) {
      if (!VOICE_OWN_FILES.test(n)) {
        throw new Error(`voice mirror: ${n} is not a name this mirror writes`);
      }
    }
    for (const n of placed) {
      await rename(join(staging, n), join(opts.downloadsDir, n));
    }
    const state: VoiceMirrorState = {
      tag: release.tag_name,
      version: manifest.version,
      mirroredAt: new Date().toISOString(),
    };
    const stateFile = join(opts.downloadsDir, STATE_FILE);
    await writeFile(`${stateFile}.tmp`, `${JSON.stringify(state)}\n`);
    await rename(`${stateFile}.tmp`, stateFile);
    log(`voice mirror: ${repo} ${release.tag_name} (${manifest.version}) is now served`);
    return release.tag_name;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * Check now and then every two minutes, like the release mirror. `hold` is true while releases
 * must not move (auto-update off); nothing is mirrored then. Errors are reported once and retried.
 */
export function startVoiceMirror(
  opts: Omit<VoiceMirrorOptions, 'channel'> & {
    channel: () => Channel | 'off';
    hold?: () => boolean;
    logError?: (msg: string) => void;
  },
  everyMs = 2 * 60 * 1000,
): () => void {
  const problems = new ProblemReporter(opts.logError ?? opts.log ?? (() => {}));
  let running = false;
  let pausedUntil = 0;
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (stopped || running || Date.now() < pausedUntil) return;
    running = true;
    try {
      const channel = opts.channel();
      if (channel === 'off' || opts.hold?.()) return;
      await mirrorVoiceOnce({ ...opts, channel });
      if (problems.clear()) opts.log?.('voice mirror: the check works again');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof RateLimitedError) {
        pausedUntil = err.resetAt ? err.resetAt.getTime() + 1000 : Date.now() + 60 * 60 * 1000;
        problems.report(`voice mirror paused: ${msg}`);
      } else {
        problems.report(`voice mirror FAILED: ${msg}`);
      }
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
