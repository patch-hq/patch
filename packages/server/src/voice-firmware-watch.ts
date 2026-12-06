// Pushes firmware updates to voice devices (spec/16 § Firmware updates).
// The reference firmware (patch-hq/patch-voice-pe) has its own releases. This
// follows its latest release and, when a new one is published, tells every
// connected voice device to look for it now (the diag `update-check` command)
// instead of leaving each to its own six-hourly check. The device installs when
// no conversation is open. NO FALLBACK: a GitHub that will not answer, or a
// device that does not take the nudge, is logged; the device's own six-hourly
// check remains the backstop.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const FIRMWARE_REPO = 'patch-hq/patch-voice-pe';

/** GitHub's unauthenticated limit is used up; nothing will be answered until `resetAt`. */
export class RateLimitedError extends Error {
  constructor(
    status: number,
    readonly resetAt: Date | null,
  ) {
    super(
      `GitHub answered ${status} (rate limited${resetAt ? ` until ${resetAt.toISOString()}` : ''})`,
    );
  }
}

export interface FirmwareWatchOptions {
  /** Where the last release seen is remembered. */
  stateFile: string;
  /** Ask every connected voice device to check now; resolves with how many were asked. */
  nudge: (tag: string) => Promise<number>;
  log: (msg: string) => void;
  logError: (msg: string) => void;
  fetchImpl?: typeof fetch;
}

interface LatestRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string }[];
}

/** The last answer GitHub gave, so the next look can be a conditional request. */
export interface ReleaseCache {
  etag: string;
  tag: string | null;
}
const sharedCache: { value: ReleaseCache | null } = { value: null };

/**
 * The tag of the latest complete release (its manifest published), or null when there is none.
 * Requests are conditional (ETag): GitHub does not count a 304 against the unauthenticated
 * rate limit, which is shared by every client behind the same address.
 */
export async function latestFirmwareTag(
  f: typeof fetch = fetch,
  cache: { value: ReleaseCache | null } = sharedCache,
): Promise<string | null> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'patch-server',
  };
  if (cache.value) headers['if-none-match'] = cache.value.etag;
  const res = await f(`https://api.github.com/repos/${FIRMWARE_REPO}/releases/latest`, { headers });
  if (res.status === 304 && cache.value) return cache.value.tag;
  if (res.status === 404) return null;
  if (!res.ok) {
    const limited = res.headers.get('x-ratelimit-remaining') === '0';
    const reset = res.headers.get('x-ratelimit-reset');
    if (limited)
      throw new RateLimitedError(res.status, reset ? new Date(Number(reset) * 1000) : null);
    throw new Error(`GitHub answered ${res.status}`);
  }
  const r = (await res.json()) as LatestRelease;
  // The device reads manifest.json; a release without it is still being published.
  const tag =
    r.draft || r.prerelease || !r.assets?.some((a) => a.name === 'manifest.json')
      ? null
      : r.tag_name;
  const etag = res.headers.get('etag');
  cache.value = etag ? { etag, tag } : null;
  return tag;
}

export function readSeenTag(file: string): string | null {
  try {
    return readFileSync(file, 'utf8').trim() || null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function writeSeenTag(file: string, tag: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${tag}\n`);
  renameSync(tmp, file);
}

/** One look at the latest release. Returns true when devices were nudged. */
export async function checkFirmwareOnce(o: FirmwareWatchOptions): Promise<boolean> {
  const tag = await latestFirmwareTag(o.fetchImpl);
  if (!tag) return false;
  const seen = readSeenTag(o.stateFile);
  if (seen === tag) return false;
  // The first look only records: a server that has never watched must not
  // announce a release that was already out.
  if (seen === null) {
    writeSeenTag(o.stateFile, tag);
    o.log(`voice firmware: following ${FIRMWARE_REPO} from ${tag}`);
    return false;
  }
  const asked = await o.nudge(tag);
  writeSeenTag(o.stateFile, tag);
  o.log(`voice firmware ${tag} published: ${asked} connected device(s) asked to check`);
  return true;
}

export function startFirmwareWatch(
  o: FirmwareWatchOptions,
  everyMs = 10 * 60 * 1000,
  now: () => number = Date.now,
): () => void {
  let running = false;
  let pausedUntil = 0;
  const tick = async (): Promise<void> => {
    if (running || now() < pausedUntil) return;
    running = true;
    try {
      await checkFirmwareOnce(o);
    } catch (err) {
      if (err instanceof RateLimitedError) {
        // A shared-address quota running out is GitHub's state, not a Patch fault, and
        // asking again before the reset only repeats it. Say so once, then wait it out;
        // the device's own six-hourly check is the backstop meanwhile.
        pausedUntil = err.resetAt ? err.resetAt.getTime() + 1000 : now() + 60 * 60 * 1000;
        o.log(`voice firmware check paused: ${err.message}`);
        return;
      }
      o.logError(
        `voice firmware check FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

export const firmwareStateFile = (dataDir: string): string => join(dataDir, 'voice-firmware-seen');
