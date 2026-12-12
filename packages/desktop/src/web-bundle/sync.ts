// Keeping the app's screens current (spec/05 § Desktop web bundle). The server
// describes the web UI it serves as one manifest (`GET /api/web-bundle`); the
// app downloads a newer version in the background as a whole, verified set and
// leaves it staged. Nothing runs from it until it is applied: by a restart the
// person asked for, or by itself while the app is idle and the account updates
// automatically.

import { BundleStore, compareVersions, type BundleManifest, type BundleRef } from './store';

/** What `GET /api/web-bundle` answers. */
export interface WebManifest extends BundleManifest {
  protocol: number;
  minSurfaceProtocol: number;
  /** The account's Update automatically switch (spec/11 § One update switch). */
  autoUpdate: boolean;
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

export class WebBundleSync {
  private inFlight: Promise<void> | null = null;
  /** The account's auto-update switch as of the last manifest read. */
  autoUpdate = false;

  constructor(
    private readonly store: BundleStore,
    /** The server's origin, as the app reaches it. */
    private readonly origin: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async manifest(): Promise<WebManifest | null> {
    const res = await this.fetchImpl(`${this.origin}/api/web-bundle`, {
      signal: AbortSignal.timeout(15_000),
    });
    // A server from before bundles are published has none to offer; the shipped screens stand.
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`the server's web bundle answered ${res.status}`);
    const m = (await res.json()) as WebManifest;
    if (typeof m.version !== 'string' || !Array.isArray(m.files)) {
      throw new Error('the server described its web bundle in a form this app does not read');
    }
    return m;
  }

  private async file(path: string): Promise<Uint8Array> {
    const res = await this.fetchImpl(
      `${this.origin}/app/${path.split('/').map(encodeURIComponent).join('/')}`,
      {
        signal: AbortSignal.timeout(120_000),
      },
    );
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * Read the manifest and, when the server serves a version newer than anything
   * held, download it whole. Throws when the server cannot be asked or a file
   * fails its check; nothing partial is kept. One check at a time.
   */
  check(): Promise<void> {
    this.inFlight ??= this.run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(): Promise<void> {
    const manifest = await this.manifest();
    if (manifest === null) return;
    this.autoUpdate = manifest.autoUpdate === true;
    const held = [this.store.active(), ...(this.store.staged() ? [this.store.staged()!] : [])];
    if (held.some((r) => compareVersions(r.version, manifest.version) >= 0)) return;
    await this.store.install(manifest, (p) => this.file(p));
  }

  /** A complete newer version waiting to run, or null. */
  staged(): BundleRef | null {
    return this.store.staged();
  }

  /** Run the staged version from now on; the caller reloads the windows. Null when nothing is staged. */
  apply(): BundleRef | null {
    const staged = this.store.staged();
    return staged ? this.store.apply(staged.version) : null;
  }
}

/**
 * Whether the staged version should be applied now without being asked: only
 * when the account updates automatically, something is staged, and no window of
 * the app is in front of the person, so a reload cannot interrupt anything.
 */
export function shouldApplyWhileIdle(args: {
  autoUpdate: boolean;
  staged: boolean;
  inCall: boolean;
  windows: readonly { visible: boolean; focused: boolean }[];
}): boolean {
  if (!args.autoUpdate || !args.staged || args.inCall) return false;
  return args.windows.every((w) => !w.focused);
}
