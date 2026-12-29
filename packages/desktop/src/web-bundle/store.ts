// The desktop app's own copy of Patch's screens (spec/11 § Desktop web bundle).
//
// The app carries the web UI it shipped with and keeps newer ones it has
// downloaded from the server. A version is only ever a whole one: it is fetched
// into a scratch folder, every file checked against the release's signed listing, and
// renamed into place with the release files that vouch for it. A folder whose release
// does not verify, or that is missing any file, is not a version and is never used.
//
//   <dir>/versions/<version>/   complete downloaded versions, each with its signed listing
//   <dir>/current.json          which of them the app runs; written atomically
//
// The shipped copy is the floor: the app runs the newest of it and the
// downloaded version `current.json` names.
//
// Any program of the same person can write to these folders, so a file is checked
// against its listing each time it is read (`read`), not only when it arrives.

import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { ReleaseVerifier } from '../first-run-api';

interface BundleFile {
  bytes: number;
  sha256: string;
}

export const WEB_BUNDLE = 'web-bundle.json';
/** The release files that vouch for a downloaded version, kept in its folder. */
const VOUCHERS = ['release.json', 'release.json.sig', WEB_BUNDLE] as const;
export type SignedListing = Record<(typeof VOUCHERS)[number], Uint8Array>;

interface Listing {
  version: string;
  /** By path relative to the bundle folder, forward slashes. */
  files: ReadonlyMap<string, BundleFile>;
}

export interface BundleRef extends Listing {
  dir: string;
  source: 'shipped' | 'downloaded';
}

/** Downloaded versions kept besides the running one: pages left open on an older one still need its chunks. */
const KEEP_OTHERS = 2;

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Orders the versions held here: negative when `a` is older. Versions are `major.minor.count`; anything else is not one. */
function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
    if (!m) throw new Error(`"${v}" is not a Patch version (major.minor.count)`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const pa = parse(a);
  const pb = parse(b);
  return pa[0]! - pb[0]! || pa[1]! - pb[1]! || pa[2]! - pb[2]!;
}

/** A file the listing names is a path inside the bundle, never one that climbs out of it. */
function inside(root: string, rel: string): string {
  const full = resolve(root, rel);
  if (rel === '' || !full.startsWith(resolve(root) + sep)) {
    throw new Error(`the bundle names a file outside itself: ${rel}`);
  }
  return full;
}

/** `web-bundle.json` as the release build writes it (scripts/build-server.mjs). */
function parseListing(json: Uint8Array): Listing {
  const { version, files } = JSON.parse(Buffer.from(json).toString('utf8')) as {
    version: string;
    files: (BundleFile & { path: string })[];
  };
  return { version, files: new Map(files.map(({ path, ...file }) => [path, file])) };
}

/** The listing the project's signature vouches for, or why it does not. */
function verifiedListing(verifier: ReleaseVerifier, signed: SignedListing): Listing {
  const release = verifier.verifyRelease(
    signed['release.json'],
    Buffer.from(signed['release.json.sig']).toString('utf8'),
  );
  verifier.checkReleaseFile(release, WEB_BUNDLE, sha256(signed[WEB_BUNDLE]));
  const listing = parseListing(signed[WEB_BUNDLE]);
  if (listing.version !== release.version) {
    throw new Error(
      `${WEB_BUNDLE} describes ${listing.version}, not release ${release.version}: refusing it`,
    );
  }
  return listing;
}

export class BundleStore {
  private readonly versions: string;
  private readonly pointer: string;
  private readonly shipped: BundleRef;
  /** What each version folder's signed listing says, read once; null when it does not verify. */
  private readonly listings = new Map<string, Listing | null>();

  constructor(
    private readonly dir: string,
    /** The web folder the app was packaged with, and the listing of it the app's archive holds. */
    shipped: { dir: string; listing: Uint8Array },
    private readonly verifier: ReleaseVerifier,
    private readonly log: (message: string) => void = (m) => console.error(`[web-bundle] ${m}`),
  ) {
    this.versions = join(dir, 'versions');
    this.pointer = join(dir, 'current.json');
    this.shipped = { ...parseListing(shipped.listing), dir: shipped.dir, source: 'shipped' };
  }

  private shippedRef(): BundleRef {
    if (!existsSync(join(this.shipped.dir, 'index.html'))) {
      throw new Error(
        `The screens this app carries are missing (no index.html in ${this.shipped.dir}). Install Patch again.`,
      );
    }
    return this.shipped;
  }

  private listingOf(version: string): Listing | null {
    let listing = this.listings.get(version);
    if (listing !== undefined) return listing;
    try {
      const dir = join(this.versions, version);
      listing = verifiedListing(this.verifier, {
        'release.json': readFileSync(join(dir, 'release.json')),
        'release.json.sig': readFileSync(join(dir, 'release.json.sig')),
        [WEB_BUNDLE]: readFileSync(join(dir, WEB_BUNDLE)),
      });
      if (listing.version !== version) throw new Error(`it is release ${listing.version}`);
    } catch (err) {
      this.log(`the screens downloaded as ${version} are not used: ${(err as Error).message}`);
      listing = null;
    }
    this.listings.set(version, listing);
    return listing;
  }

  /** The downloaded version `version`, when its release verifies and every file it lists is there. */
  private download(version: string): BundleRef | null {
    const dir = join(this.versions, version);
    const listing = existsSync(dir) ? this.listingOf(version) : null;
    if (!listing) return null;
    for (const [path, { bytes }] of listing.files) {
      const full = inside(dir, path);
      if (!existsSync(full) || statSync(full).size !== bytes) return null;
    }
    return { ...listing, dir, source: 'downloaded' };
  }

  private folders(): string[] {
    if (!existsSync(this.versions)) return [];
    return readdirSync(this.versions).filter((name) => !name.includes('.partial'));
  }

  /** Every complete downloaded version, newest first. */
  downloaded(): BundleRef[] {
    return this.folders()
      .flatMap((name) => this.download(name) ?? [])
      .sort((a, b) => compareVersions(b.version, a.version));
  }

  /** The version the app runs: the newest of the shipped one and the one `current.json` names. */
  active(): BundleRef {
    const shipped = this.shippedRef();
    let named: string | null = null;
    if (existsSync(this.pointer)) {
      try {
        named =
          (JSON.parse(readFileSync(this.pointer, 'utf8')) as { version?: string }).version ?? null;
      } catch (err) {
        // Re-derivable: the next apply writes it again. Said loudly, not hidden.
        this.log(
          `current.json is unreadable (${(err as Error).message}); running the shipped screens`,
        );
      }
    }
    if (named === null) return shipped;
    const ref = this.downloaded().find((r) => r.version === named);
    if (!ref) {
      this.log(
        `current.json names ${named}, which is not a complete download; running the shipped screens`,
      );
      return shipped;
    }
    return compareVersions(ref.version, shipped.version) > 0 ? ref : shipped;
  }

  /** A complete downloaded version newer than the one running, waiting for a restart. */
  staged(): BundleRef | null {
    const running = this.active();
    const newest = this.downloaded()[0];
    return newest && compareVersions(newest.version, running.version) > 0 ? newest : null;
  }

  /** The versions to look in for a content-hashed asset: the running one first, then every other one held. */
  holders(): BundleRef[] {
    const running = this.active();
    const others = this.downloaded().filter((r) => r.dir !== running.dir);
    return [running, ...others, ...(running.source === 'shipped' ? [] : [this.shipped])];
  }

  /**
   * The bytes of one file of a version, or null when the version has no such file. Bytes
   * other than the listed ones are never returned: a downloaded version holding any is
   * thrown away, so the next load runs what is left and the next check downloads it again.
   */
  read(ref: BundleRef, path: string): Buffer | null {
    const file = ref.files.get(path);
    if (!file) return null;
    const bytes = readFileSync(inside(ref.dir, path));
    if (sha256(bytes) !== file.sha256) {
      if (ref.source === 'downloaded') rmSync(ref.dir, { recursive: true, force: true });
      throw new Error(`${path} was changed after version ${ref.version} was ${ref.source}`);
    }
    return bytes;
  }

  /**
   * Fetch every file `signed` lists into a scratch folder, check each against its
   * size and sha256, and rename the folder into place. A listing that does not verify,
   * or anything short of the whole, throws and leaves no version behind.
   */
  async install(
    signed: SignedListing,
    fetchFile: (path: string) => Promise<Uint8Array>,
  ): Promise<void> {
    const { version, files } = verifiedListing(this.verifier, signed);
    if (this.download(version)) return;
    const target = join(this.versions, version);
    mkdirSync(this.versions, { recursive: true });
    this.sweepScratch();
    const scratch = `${target}.partial-${randomBytes(4).toString('hex')}`;
    try {
      for (const [path, file] of files) {
        const dest = inside(scratch, path);
        const bytes = await fetchFile(path);
        if (bytes.byteLength !== file.bytes) {
          throw new Error(`${path} arrived ${bytes.byteLength} bytes, expected ${file.bytes}`);
        }
        if (sha256(bytes) !== file.sha256) throw new Error(`${path} does not match its checksum`);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, bytes);
      }
      for (const name of VOUCHERS) writeFileSync(join(scratch, name), signed[name]);
      rmSync(target, { recursive: true, force: true });
      renameSync(scratch, target);
      this.listings.delete(version);
    } catch (err) {
      rmSync(scratch, { recursive: true, force: true });
      throw err;
    }
  }

  /** Run `version` from now on. Refuses a version that is not whole. */
  apply(version: string): BundleRef {
    const ref = this.downloaded().find((r) => r.version === version);
    if (!ref) throw new Error(`${version} is not a complete download, so it cannot be applied`);
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.pointer}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version }));
    renameSync(tmp, this.pointer);
    this.prune();
    return ref;
  }

  /** Drop incomplete scratch folders from an earlier run. */
  private sweepScratch(): void {
    for (const e of readdirSync(this.versions, { withFileTypes: true })) {
      if (e.name.includes('.partial'))
        rmSync(join(this.versions, e.name), { recursive: true, force: true });
    }
  }

  /** Keep the running version and the two before it, and nothing that is not a version. */
  private prune(): void {
    const running = this.active();
    const keep = new Set([running.dir]);
    for (const r of this.downloaded()) {
      if (keep.size > KEEP_OTHERS) break;
      keep.add(r.dir);
    }
    for (const name of this.folders()) {
      const dir = join(this.versions, name);
      if (!keep.has(dir)) rmSync(dir, { recursive: true, force: true });
    }
  }
}
