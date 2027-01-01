// Follows a release channel on GitHub and mirrors it into this server's
// downloads folder, which the server already serves to its hosts, desktop app
// and phone (the update channel of spec/11 § Version reporting).
//
// Nothing about delivery changes for a client. A host asks THIS server for
// `host-latest.json`, the desktop app for `latest-mac.yml`, the phone for
// `android-latest.json`; what changes is where this server gets them from: a
// published release instead of a deploy someone ran by hand.
//
// The repository is the project's (release-channel.ts); the channel is the
// operator's one choice, `patch-server channel stable|dev|off`. A server that
// installed itself also installs the server release it mirrors (self-update.ts).
//
// What is mirrored is what the project's release key signed (@patch/auth
// release.ts): `release.json` is fetched and verified first, a release signed as
// older than what this server runs or already serves is refused, as is one not
// signed as stable when that is the channel, and every file is hashed on its way
// to disk and held to the digest the signed manifest gives.
// Release tags and the prerelease flag are GitHub's and unsigned; they say where
// to look, never which release is newer or stable.
//
// NO FALLBACK: a release that fails any of that, two host manifests that
// disagree about the build, or a GitHub that will not answer is an error that is
// logged and retried next time. The folder is never left half-updated:
// everything is downloaded and checked in a staging directory first, then moved
// into place, manifests last.

import {
  checkReleaseFile,
  compareVersions,
  isStableRelease,
  RELEASE_MANIFEST,
  RELEASE_PUBLIC_KEY,
  RELEASE_SIGNATURE,
  ReleaseRefused,
  verifyRelease,
  type ReleaseManifest,
} from '@patch/auth';
import { githubHeaders, ProblemReporter, RateLimitedError, throwIfRefused } from './github-api.js';
import { MANIFEST, pruneDownloads } from './release-prune.js';
import { VOICE_OWN_FILES } from './voice-files.js';
import { VERSION } from './version.js';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

export type Channel = 'stable' | 'dev';

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}
export interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  assets: ReleaseAsset[];
}

export interface MirrorState {
  tag: string;
  /** The signed version of the release that was mirrored. */
  version: string;
  mirroredAt: string;
}

/** Host manifest as build-host writes it; only what the merge needs is typed. */
interface HostManifest {
  version: string;
  gitSha: string;
  artifacts: { target: string }[];
  [k: string]: unknown;
}

const STATE_FILE = 'release-mirror.json';
const RELEASE_FILES = [RELEASE_MANIFEST, RELEASE_SIGNATURE];

/** Manifests clients poll; moved into place after the files they name. */
const isManifest = (n: string) =>
  n === 'host-latest.json' || RELEASE_FILES.includes(n) || MANIFEST.test(n);

/**
 * The newest development build, or undefined when there is none. Promoted ones are left
 * out: each is an older build published again.
 */
export function newestDevBuild(releases: Release[]): Release | undefined {
  return releases
    .filter((r) => !r.draft && r.published_at && r.prerelease)
    .sort((a, b) => Date.parse(b.published_at!) - Date.parse(a.published_at!))[0];
}

/**
 * One manifest from the per-target ones a release carries
 * (`host-latest-<target>.json`), for hosts that read `host-latest.json`. They
 * must describe ONE build: mixing two would install code that claims to be a
 * version it is not. Everything else in them is carried as published.
 */
export function mergeHostManifests(manifests: HostManifest[]): HostManifest {
  const [first, ...rest] = manifests;
  if (!first) throw new Error('the release has no host manifest');
  for (const m of rest) {
    if (m.version !== first.version || m.gitSha !== first.gitSha) {
      throw new Error(
        `host manifests disagree: ${first.version} (${first.gitSha}) vs ${m.version} (${m.gitSha})`,
      );
    }
  }
  const byTarget = new Map<string, HostManifest['artifacts'][number]>();
  for (const m of manifests) for (const a of m.artifacts) byTarget.set(a.target, a);
  return { ...first, artifacts: [...byTarget.values()] };
}

/** A file's sha256, read as a stream: release files are hundreds of megabytes. */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/**
 * The signed manifest of the release in the downloads folder, verified as it is
 * read; null when no signed release has been mirrored.
 */
export async function readServedRelease(
  downloadsDir: string,
  publicKey: string = RELEASE_PUBLIC_KEY,
): Promise<ReleaseManifest | null> {
  if (!existsSync(join(downloadsDir, RELEASE_MANIFEST))) return null;
  return verifyRelease(
    await readFile(join(downloadsDir, RELEASE_MANIFEST)),
    await readFile(join(downloadsDir, RELEASE_SIGNATURE), 'utf8'),
    publicKey,
  );
}

/**
 * A stable release's fixed-name copies for the website (scripts/promote.mjs).
 * No client asks a server for them, and each is a full duplicate of a file that
 * is mirrored under its versioned name.
 */
export const STABLE_ALIAS_ASSETS = new Set([
  'Patch-mac-arm64.zip',
  'Patch-mac-arm64.dmg',
  'Patch-linux-x86_64.AppImage',
  'Patch-linux-amd64.deb',
  'Patch-android.apk',
]);
const SERVER_RELEASE = /^(patch-server\.tar\.gz(\.sha256)?|install\.sh)$/;
const HOST_MANIFEST = /^host-latest-.+\.json$/;
// What a release carries that this server does not serve: the server's own
// versioned tarball (SERVER_RELEASE holds the fixed-name one) and the files the
// phone's signed manifest names, which stay on the release where its signed
// URLs point (spec/11 § Mobile updates).
const NOT_SERVED = [/^patch-server-.+\.tar\.gz$/, /^mobile-update-.+/];

export interface MirrorPlan {
  /** Into `server-release/`. */
  serverRelease: string[];
  /** Per-target host manifests, merged into one `host-latest.json`. */
  hostManifests: string[];
  /** Copied into the downloads folder as published. */
  files: string[];
}

/**
 * Everything the mirror takes from a release besides its signed manifest,
 * derived from the release's own asset names: whatever the release publishes is
 * served unless it is named above as not to be. A new artifact or manifest kind
 * is mirrored by being published; it is not listed anywhere here.
 */
export function planMirror(assetNames: string[]): MirrorPlan {
  // Patch Voice's own files are mirrored from Patch Voice's release only (voice-release-mirror.ts).
  const taken = assetNames.filter((n) => VOICE_OWN_FILES.test(n));
  if (taken.length > 0) {
    throw new ReleaseRefused(
      `the release carries ${taken.join(', ')}, which are Patch Voice's own files and not this release's to serve: refusing it`,
    );
  }
  const rest = assetNames.filter((n) => !STABLE_ALIAS_ASSETS.has(n) && !RELEASE_FILES.includes(n));
  return {
    serverRelease: rest.filter((n) => SERVER_RELEASE.test(n)),
    hostManifests: rest.filter((n) => HOST_MANIFEST.test(n)),
    files: rest.filter(
      (n) =>
        !SERVER_RELEASE.test(n) && !HOST_MANIFEST.test(n) && !NOT_SERVED.some((re) => re.test(n)),
    ),
  };
}

/** True when everything the plan serves is already in the downloads folder. */
function isServed(dir: string, plan: MirrorPlan): boolean {
  return (
    [...RELEASE_FILES, ...plan.files].every((n) => existsSync(join(dir, n))) &&
    plan.serverRelease.every((n) => existsSync(join(dir, 'server-release', n))) &&
    (plan.hostManifests.length === 0 || existsSync(join(dir, 'host-latest.json')))
  );
}

export interface MirrorOptions {
  repo: string;
  channel: Channel;
  downloadsDir: string;
  fetchImpl?: typeof fetch;
  log?: (msg: string) => void;
  /**
   * Only note which release is available, without mirroring it. Used while the
   * auto-update switch is off, so nothing a host or the desktop app reads from
   * downloads/ moves until the user asks (update-control.ts).
   */
  peekOnly?: boolean;
  /** Environment holding the GitHub token (PATCH_GITHUB_TOKEN); the process's by default. */
  env?: NodeJS.ProcessEnv;
  /** The version this server runs; its own by default. */
  running?: string;
  /** The key releases must be signed with; the project's by default. Replaced in tests. */
  publicKey?: string;
  /** The key a stable release must be signed with too; the project's by default. Replaced in tests. */
  stableKey?: string;
}

/**
 * The last release list GitHub sent and its ETag. Asking again with the ETag
 * costs nothing against the rate limit when nothing changed (304).
 */
const listCache = new Map<string, { etag: string; list: Release[] }>();

/** Test seam: forget the cached release list. */
export function resetReleaseListCache(): void {
  listCache.clear();
}

const AVAILABLE_FILE = 'release-available.json';

export interface AvailableRelease {
  tag: string;
  /** The release's signed version. */
  version: string;
  seenAt: string;
}

/** The newest release the channel offers, as last seen by a check; null if never seen. */
export function readAvailableRelease(downloadsDir: string): AvailableRelease | null {
  const file = join(downloadsDir, AVAILABLE_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as AvailableRelease;
  } catch {
    return null;
  }
}

/**
 * What was last mirrored, or null. The record is re-derivable (the next check
 * just mirrors the release again), so a corrupt file is reported and read as
 * nothing mirrored rather than failing every check forever.
 */
export function readMirrorState(
  downloadsDir: string,
  log: (msg: string) => void = () => {},
): MirrorState | null {
  const file = join(downloadsDir, STATE_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as MirrorState;
  } catch (err: unknown) {
    log(
      `release mirror: ${STATE_FILE} is corrupt (${err instanceof Error ? err.message : String(err)}); mirroring again`,
    );
    return null;
  }
}

/** What the last scheduled check said, so the rest of the server can say why there is no release to offer. */
let lastCheckProblem: string | null = null;

/** Why the last release check failed (e.g. GitHub answered 403), or null when it succeeded or has not run. */
export function releaseCheckProblem(): string | null {
  return lastCheckProblem;
}

/** Test seam: forget the last check. */
export function resetReleaseCheckProblem(): void {
  lastCheckProblem = null;
}

/**
 * Check the channel once and mirror its release if it is verified and not yet
 * served. Resolves to the tag now mirrored, or null when there was nothing to
 * do; throws ReleaseRefused for a release that must not be served.
 */
export async function mirrorOnce(opts: MirrorOptions): Promise<string | null> {
  const f = opts.fetchImpl ?? fetch;
  const log = opts.log ?? (() => {});
  // The token goes to api.github.com only; asset downloads go to github.com and
  // its CDN, which are not rate limited and must not be sent it.
  const get = async (url: string): Promise<Response> => {
    const res = await f(url, {
      headers: { accept: 'application/octet-stream', 'user-agent': 'patch-server' },
      redirect: 'follow',
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res;
  };

  // GitHub only proposes a release; what may be taken is decided below, from what is signed.
  const stable = opts.channel === 'stable';
  const listUrl = `https://api.github.com/repos/${opts.repo}/releases${stable ? '/latest' : '?per_page=30'}`;
  const cached = listCache.get(listUrl);
  const listRes = await f(listUrl, {
    headers: githubHeaders(cached ? { 'if-none-match': cached.etag } : {}, opts.env),
    signal: AbortSignal.timeout(60_000),
  });
  // Nothing published to follow, or a repository that is not public yet: not a fault.
  if (listRes.status === 404) {
    log(`release mirror: ${opts.repo} has no published releases`);
    return null;
  }
  let list: Release[];
  if (listRes.status === 304 && cached) {
    list = cached.list;
  } else {
    await throwIfRefused(listRes, `listing ${opts.repo} releases`, opts.env);
    list = [(await listRes.json()) as Release | Release[]].flat();
    const etag = listRes.headers.get('etag');
    if (etag) listCache.set(listUrl, { etag, list });
    else listCache.delete(listUrl);
  }
  const release = stable ? list[0] : newestDevBuild(list);
  if (!release) {
    log(`release mirror: ${opts.repo} has no ${opts.channel} release yet`);
    return null;
  }
  const served = readMirrorState(opts.downloadsDir, log);
  const assets = new Map(release.assets.map((a) => [a.name, a]));
  const plan = planMirror([...assets.keys()]);
  // The tag only recognises a release this server has already dealt with, so an
  // unchanged channel costs no download. A release mirrored by older code that
  // served less is mirrored again.
  const seen = opts.peekOnly
    ? readAvailableRelease(opts.downloadsDir)?.tag
    : isServed(opts.downloadsDir, plan) && served?.tag;
  if (seen === release.tag_name) return null;

  const assetResponse = async (name: string): Promise<Response> => {
    const a = assets.get(name);
    if (!a) throw new Error(`release ${release.tag_name} has no ${name}`);
    return get(a.browser_download_url);
  };
  if (!RELEASE_FILES.every((n) => assets.has(n))) {
    throw new ReleaseRefused(
      `release ${release.tag_name} carries no signed ${RELEASE_MANIFEST}: it cannot be verified, refusing it`,
    );
  }
  const manifestBytes = Buffer.from(await (await assetResponse(RELEASE_MANIFEST)).arrayBuffer());
  const signature = await (await assetResponse(RELEASE_SIGNATURE)).text();
  const manifest = verifyRelease(manifestBytes, signature, opts.publicKey);

  // What may be taken: on the stable channel only a build signed as stable, and on
  // either nothing signed as older than what this server runs or already serves. Its
  // own version is taken, so it can serve the hosts and apps that belong to it;
  // self-update.ts installs only a newer one.
  if (stable && !isStableRelease(manifest, manifestBytes, signature, opts.stableKey)) {
    throw new ReleaseRefused(`release ${release.tag_name} is not signed as stable: refusing it`);
  }
  for (const [have, what] of [
    [opts.running ?? VERSION, 'this server runs'],
    [served?.version, 'this server already serves'],
  ] as const) {
    if (have === undefined) continue;
    const cmp = compareVersions(manifest.version, have);
    if (cmp === null || cmp < 0) {
      throw new ReleaseRefused(
        `release ${release.tag_name} is signed as ${manifest.version}, ` +
          `${cmp === null ? 'which cannot be compared with' : 'older than'} the ${have} ${what}: refusing it`,
      );
    }
  }

  await mkdir(opts.downloadsDir, { recursive: true });
  if (opts.peekOnly) {
    // Only a note of what is on offer; a mirrored release speaks for itself.
    const available: AvailableRelease = {
      tag: release.tag_name,
      version: manifest.version,
      seenAt: new Date().toISOString(),
    };
    await writeFile(join(opts.downloadsDir, AVAILABLE_FILE), JSON.stringify(available));
    return null;
  }
  const record = async (): Promise<void> => {
    const state: MirrorState = {
      tag: release.tag_name,
      version: manifest.version,
      mirroredAt: new Date().toISOString(),
    };
    // Temp + rename, so a crash mid-write cannot leave a truncated record.
    const stateFile = join(opts.downloadsDir, STATE_FILE);
    await writeFile(`${stateFile}.tmp`, `${JSON.stringify(state)}\n`);
    await rename(`${stateFile}.tmp`, stateFile);
  };
  // The same build under another tag (a stable release re-publishes a dev one).
  if (served?.version === manifest.version && isServed(opts.downloadsDir, plan)) {
    await record();
    log(
      `release mirror: ${release.tag_name} is the ${manifest.version} already served from ${served.tag}`,
    );
    return null;
  }

  // Streamed to disk and hashed on the way: a release file is never held whole
  // in memory, and never kept unless it is the file the signed manifest names.
  // One already served that is that very file is linked, not fetched again: a release
  // is published again under another tag when its Mac app lands, with everything else unchanged.
  const download = async (name: string, to: string, have: string): Promise<void> => {
    if (existsSync(have) && (await sha256File(have)) === manifest.files[name]?.sha256) {
      await link(have, to);
      return;
    }
    const body = (await assetResponse(name)).body;
    if (!body) throw new Error(`release ${release.tag_name}: ${name} has no body`);
    const hash = createHash('sha256');
    await pipeline(
      Readable.fromWeb(body as WebReadableStream<Uint8Array>),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(to),
    );
    checkReleaseFile(manifest, name, hash.digest('hex'));
  };

  // Everything below runs while the server serves, so none of it blocks the event loop.
  // Files in the staging root go to the downloads root; its folders are handled by name.
  const staging = join(opts.downloadsDir, `.mirror-${release.tag_name.replace(/[^\w.-]/g, '_')}`);
  const stagedHosts = join(staging, 'host-manifests');
  await rm(staging, { recursive: true, force: true });
  await mkdir(join(staging, 'server-release'), { recursive: true });
  await mkdir(stagedHosts);

  try {
    for (const name of plan.serverRelease) {
      await download(
        name,
        join(staging, 'server-release', name),
        join(opts.downloadsDir, 'server-release', name),
      );
    }
    for (const name of plan.files) {
      await download(name, join(staging, name), join(opts.downloadsDir, name));
    }
    if (plan.hostManifests.length > 0) {
      // Served merged, so there is never one of these to reuse.
      for (const name of plan.hostManifests)
        await download(name, join(stagedHosts, name), join(opts.downloadsDir, name));
      const merged = mergeHostManifests(
        await Promise.all(
          plan.hostManifests.map(
            async (n) => JSON.parse(await readFile(join(stagedHosts, n), 'utf8')) as HostManifest,
          ),
        ),
      );
      await writeFile(join(staging, 'host-latest.json'), `${JSON.stringify(merged, null, 2)}\n`);
    }
    await writeFile(join(staging, RELEASE_MANIFEST), manifestBytes);
    await writeFile(join(staging, RELEASE_SIGNATURE), signature);

    // Into place: artifacts first, then the manifests clients poll, so a client
    // never sees a manifest whose files are not there yet.
    const move = async (from: string, to: string) => {
      await mkdir(join(to, '..'), { recursive: true });
      await rename(from, to);
    };
    const staged = (await readdir(staging, { withFileTypes: true }))
      .filter((e) => e.isFile())
      .map((e) => e.name);
    for (const n of staged.filter((n) => !isManifest(n)))
      await move(join(staging, n), join(opts.downloadsDir, n));
    for (const n of await readdir(join(staging, 'server-release'))) {
      await move(join(staging, 'server-release', n), join(opts.downloadsDir, 'server-release', n));
    }
    for (const n of staged.filter((n) => isManifest(n)))
      await move(join(staging, n), join(opts.downloadsDir, n));
    await record();
    log(`release mirror: ${opts.repo} ${release.tag_name} (${manifest.version}) is now served`);
    return release.tag_name;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * Check now and then every two minutes: one conditional GitHub call per check
 * (an unchanged list answers 304 and is free), authenticated with
 * PATCH_GITHUB_TOKEN. The channel is asked for
 * on every check, so an operator changing it is followed without a restart;
 * `off` skips the check. `afterCheck` runs after every check that was not
 * skipped (the server's self-update). Errors are logged and retried, never fatal.
 */
export function startReleaseMirror(
  opts: Omit<MirrorOptions, 'channel'> & {
    channel: () => Channel | 'off';
    afterCheck?: () => Promise<void>;
    /** True while releases must not move (auto-update off, no update requested). */
    hold?: () => boolean;
    /** Receives a function that runs a check at once (after "Update everything"). */
    onCheckNow?: (checkNow: () => void) => void;
    /** Receives problems (GitHub refusing, a refused release, a self-update that cannot run), once per distinct problem. */
    logError?: (msg: string) => void;
  },
  everyMs = 2 * 60 * 1000,
): () => void {
  const log = opts.log ?? (() => {});
  // A check can outlast the interval (a slow download); the next one waits its turn rather than racing it.
  let running = false;
  // A rate-limited GitHub is not asked again before its quota resets.
  let pausedUntil = 0;
  // Once stopped, no check begins and none that is under way goes on to `afterCheck`: a server that is
  // shutting down must not start installing, so a check that does run proves it is not stopping.
  let stopped = false;
  const problems = new ProblemReporter(opts.logError ?? log);
  const updateProblems = new ProblemReporter(opts.logError ?? log);
  const tick = async () => {
    if (stopped || running || Date.now() < pausedUntil) return;
    running = true;
    try {
      await check();
    } finally {
      running = false;
    }
  };
  const check = async () => {
    let channel: Channel | 'off';
    let held = false;
    try {
      channel = opts.channel();
      if (channel === 'off') return;
      held = opts.hold?.() ?? false;
      if (held) {
        await mirrorOnce({ ...opts, channel, peekOnly: true });
      } else {
        await mirrorOnce({ ...opts, channel });
      }
      lastCheckProblem = null;
      if (problems.clear()) log('release mirror: the check works again');
      if (held) return;
    } catch (err: unknown) {
      lastCheckProblem = err instanceof Error ? err.message : String(err);
      if (err instanceof RateLimitedError) {
        pausedUntil = err.resetAt ? err.resetAt.getTime() + 1000 : Date.now() + 60 * 60 * 1000;
        problems.report(`release mirror paused: ${lastCheckProblem}`);
      } else {
        problems.report(`release mirror FAILED: ${lastCheckProblem}`);
      }
      return;
    }
    try {
      await pruneDownloads(opts.downloadsDir, log);
    } catch (err: unknown) {
      log(`release prune FAILED: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (stopped) return;
    try {
      await opts.afterCheck?.();
      updateProblems.clear();
    } catch (err: unknown) {
      updateProblems.report(
        `self-update FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
  void tick();
  opts.onCheckNow?.(() => void tick());
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
