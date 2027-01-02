// Keeping the app's screens current (spec/05 § Desktop web bundle). The server
// publishes the release it runs: release.json, signed by the project key, names
// `web-bundle.json`, which lists every file of the web UI. The app downloads a
// newer version in the background as a whole set checked against that list and
// leaves it staged. Nothing runs from it until it is applied: by a restart the
// person asked for, or by itself while the app is idle and the account updates
// automatically.

import { loadFirstRun, type ReleaseVerifier } from '../first-run-api';
import { fetchReleaseFile, serverFeed, type Fetch } from '../updater';
import { BundleStore, WEB_BUNDLE, type BundleRef } from './store';

export class WebBundleSync {
  private inFlight: Promise<void> | null = null;
  /** The account's Update automatically switch (spec/11 § One update switch), as last read. */
  autoUpdate = false;

  constructor(
    private readonly store: BundleStore,
    /** The server's origin, as the app reaches it. */
    private readonly origin: string,
    private readonly verifier: ReleaseVerifier = loadFirstRun(),
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  /** `GET /api/web-bundle` says how the account updates; what it lists is not what gets installed. */
  private async readAutoUpdate(): Promise<boolean> {
    const res = await this.fetchImpl(`${this.origin}/api/web-bundle`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`the server's web bundle answered ${res.status}`);
    return ((await res.json()) as { autoUpdate?: unknown }).autoUpdate === true;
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
   * Verify the server's release and, when it is newer than anything held,
   * download its web UI whole. Throws when the server cannot be asked, the
   * release does not verify or a file fails its check; nothing partial is kept.
   * One check at a time.
   */
  check(): Promise<void> {
    this.inFlight ??= this.run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(): Promise<void> {
    this.autoUpdate = await this.readAutoUpdate();
    const fetched = (name: string): Promise<Uint8Array> =>
      fetchReleaseFile(serverFeed(this.origin), name, this.fetchImpl);
    const manifest = await fetched('release.json');
    const signature = await fetched('release.json.sig');
    const release = this.verifier.verifyRelease(manifest, Buffer.from(signature).toString('utf8'));
    const staged = this.store.staged();
    for (const held of [this.store.active(), ...(staged ? [staged] : [])]) {
      const cmp = this.verifier.compareVersions(release.version, held.version);
      if (cmp === null) {
        throw new Error(`cannot compare release ${release.version} with the ${held.version} held`);
      }
      // A release that is not newer has nothing to give: the server runs what is held, or
      // an older release, which stays signed for ever and must never replace a newer one.
      if (cmp <= 0) return;
    }
    await this.store.install(
      {
        'release.json': manifest,
        'release.json.sig': signature,
        [WEB_BUNDLE]: await fetched(WEB_BUNDLE),
      },
      (p) => this.file(p),
    );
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
