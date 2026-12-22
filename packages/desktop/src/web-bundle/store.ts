// The desktop app's own copy of Patch's screens (spec/05 § Desktop web bundle).
//
// The app carries the web UI it shipped with and keeps newer ones it has
// downloaded from the server. A version is only ever a whole one: it is fetched
// into a scratch folder, every file checked against the release's signed listing, and
// renamed into place with its own manifest written last. A folder without that
// manifest, or missing any file, is not a version and is never used.
//
//   <dir>/versions/<version>/   complete downloaded versions (bundle.json last)
//   <dir>/current.json          which of them the app runs; written atomically
//
// The shipped copy is the floor: the app runs the newest of it and the
// downloaded version `current.json` names.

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

export interface BundleFile {
  /** Relative to the bundle folder, forward slashes. */
  path: string;
  size: number;
  sha256: string;
}

export interface BundleManifest {
  version: string;
  files: BundleFile[];
}

export interface BundleRef {
  version: string;
  dir: string;
  source: 'shipped' | 'downloaded';
}

const MANIFEST_FILE = 'bundle.json';
/** Downloaded versions kept besides the running one: pages left open on an older one still need its chunks. */
const KEEP_OTHERS = 2;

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

/** A file the manifest names is a path inside the bundle, never one that climbs out of it. */
function inside(root: string, rel: string): string {
  const full = resolve(root, rel);
  if (rel === '' || !full.startsWith(resolve(root) + sep)) {
    throw new Error(`the bundle names a file outside itself: ${rel}`);
  }
  return full;
}

function readManifest(dir: string): BundleManifest | null {
  const file = join(dir, MANIFEST_FILE);
  if (!existsSync(file)) return null;
  try {
    const m = JSON.parse(readFileSync(file, 'utf8')) as BundleManifest;
    return typeof m.version === 'string' && Array.isArray(m.files) ? m : null;
  } catch {
    return null;
  }
}

/** Whether `dir` holds every file its manifest names, at the size it names. */
export function isComplete(dir: string): boolean {
  const manifest = readManifest(dir);
  if (!manifest) return false;
  try {
    return manifest.files.every((f) => {
      const full = inside(dir, f.path);
      return existsSync(full) && statSync(full).size === f.size;
    });
  } catch {
    return false;
  }
}

function shippedVersion(dir: string): string {
  const file = join(dir, 'version.json');
  if (!existsSync(file)) {
    throw new Error(`The screens this app carries are missing (no ${file}). Install Patch again.`);
  }
  const v = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
  if (typeof v !== 'string') throw new Error(`${file} names no version. Install Patch again.`);
  return v;
}

export class BundleStore {
  private readonly versions: string;
  private readonly pointer: string;

  constructor(
    private readonly dir: string,
    /** The web folder the app was packaged with. */
    private readonly shipped: string,
    private readonly log: (message: string) => void = (m) => console.error(`[web-bundle] ${m}`),
  ) {
    this.versions = join(dir, 'versions');
    this.pointer = join(dir, 'current.json');
  }

  private shippedRef(): BundleRef {
    if (!existsSync(join(this.shipped, 'index.html'))) {
      throw new Error(
        `The screens this app carries are missing (no index.html in ${this.shipped}). Install Patch again.`,
      );
    }
    return { version: shippedVersion(this.shipped), dir: this.shipped, source: 'shipped' };
  }

  /** Every complete downloaded version, newest first. */
  downloaded(): BundleRef[] {
    if (!existsSync(this.versions)) return [];
    return readdirSync(this.versions, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.includes('.partial'))
      .map((e) => ({
        version: e.name,
        dir: join(this.versions, e.name),
        source: 'downloaded' as const,
      }))
      .filter((r) => isComplete(r.dir))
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

  /** Folders to look in for a content-hashed asset: the running version first, then every other one held. */
  assetDirs(): string[] {
    const running = this.active();
    const others = this.downloaded()
      .filter((r) => r.dir !== running.dir)
      .map((r) => r.dir);
    const shipped = running.source === 'shipped' ? [] : [this.shipped];
    return [running.dir, ...others, ...shipped];
  }

  /**
   * Fetch every file of `manifest` into a scratch folder, check each against its
   * size and sha256, write the manifest last and rename the folder into place.
   * Anything short of that throws and leaves no version behind.
   */
  async install(
    manifest: BundleManifest,
    fetchFile: (path: string) => Promise<Uint8Array>,
  ): Promise<BundleRef> {
    const target = join(this.versions, manifest.version);
    if (isComplete(target)) return { version: manifest.version, dir: target, source: 'downloaded' };
    mkdirSync(this.versions, { recursive: true });
    this.sweepScratch();
    const scratch = `${target}.partial-${randomBytes(4).toString('hex')}`;
    try {
      for (const file of manifest.files) {
        const dest = inside(scratch, file.path);
        const bytes = await fetchFile(file.path);
        if (bytes.byteLength !== file.size) {
          throw new Error(`${file.path} arrived ${bytes.byteLength} bytes, expected ${file.size}`);
        }
        const sum = createHash('sha256').update(bytes).digest('hex');
        if (sum !== file.sha256) throw new Error(`${file.path} does not match its checksum`);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, bytes);
      }
      writeFileSync(join(scratch, MANIFEST_FILE), JSON.stringify(manifest));
      rmSync(target, { recursive: true, force: true });
      renameSync(scratch, target);
    } catch (err) {
      rmSync(scratch, { recursive: true, force: true });
      throw err;
    }
    return { version: manifest.version, dir: target, source: 'downloaded' };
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

  /** Keep the running version and the two before it. */
  private prune(): void {
    const running = this.active();
    const keep = new Set([running.dir]);
    for (const r of this.downloaded()) {
      if (keep.size > KEEP_OTHERS) break;
      keep.add(r.dir);
    }
    for (const r of this.downloaded()) {
      if (!keep.has(r.dir)) rmSync(r.dir, { recursive: true, force: true });
    }
  }
}
