import { unwatchFile, watchFile } from 'node:fs';
import type { WireEvent } from '@patch/wire';
import type { Sender } from '../link/router.js';
import { isCanonicalAbsolute } from './errors.js';
import { read } from './ops.js';

const POLL_MS = 500;

/** `path` may have changed on this host's disk; `version` is what it holds now, where that is known. */
export const fileChanged = (hostId: string, path: string, version?: string): WireEvent => ({
  type: 'patch.host_file_changed',
  hostId,
  path,
  ...(version !== undefined ? { version } : {}),
  at: Date.now(),
});

/** Watches the files surfaces have open, whoever writes them (spec/02 § Open files). */
export class OpenFiles {
  private readonly stops = new Map<string, () => void>();

  constructor(
    private readonly hostId: string,
    private readonly pollMs = POLL_MS,
  ) {}

  /** `paths` replaces what was watched. Each new one is announced once: it may have changed since a surface read it. */
  set(paths: readonly string[], send: Sender): void {
    const open = new Set(paths.filter(isCanonicalAbsolute));
    for (const [path, stop] of this.stops) {
      if (open.has(path)) continue;
      stop();
      this.stops.delete(path);
    }
    for (const path of open) {
      if (this.stops.has(path)) continue;
      const announce = (): void => void this.announce(path, send);
      // Polled, not `fs.watch`: this follows a file replaced by a rename, reached through a symlink,
      // or in a folder that is removed and made again, and works on a network disk.
      watchFile(path, { interval: this.pollMs, persistent: false }, announce);
      this.stops.set(path, () => unwatchFile(path, announce));
      announce();
    }
  }

  clear(): void {
    for (const stop of this.stops.values()) stop();
    this.stops.clear();
  }

  private async announce(path: string, send: Sender): Promise<void> {
    // A file that cannot be read is announced without a version: the surface's own read says why.
    const version = await read(path).then(
      (file) => file.version,
      () => undefined,
    );
    if (this.stops.has(path)) send(fileChanged(this.hostId, path, version));
  }
}
