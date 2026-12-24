// The JSON file a page was published with (spec/14 § Artifacts — Live data). Whatever writes it (the
// agent's own edit, a script it runs), the server is sent the new contents, and every open copy of
// the page shows them. The pages followed are kept on disk, so a host restart carries on.

import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import type { ServerApiRpc } from './accountsClient.js';
import {
  ArtifactInputError,
  resolveChatFile,
  statWithin,
  type ChatFileRoots,
} from './artifacts.js';
import { readJson, writeJsonAtomic } from './turnDir.js';

export const MAX_ARTIFACT_DATA_BYTES = 1024 * 1024;
const POLL_MS = 500;
const RETRY_MS = 10_000;

/** A page's data file inside the chat's own folders, read and checked. */
export function readArtifactData(
  roots: ChatFileRoots,
  path: string,
): { absPath: string; data: unknown } {
  const { absPath } = resolveChatFile(roots.folder, path, roots.extraRoots);
  if (!/\.json$/i.test(absPath)) throw new ArtifactInputError(`data must be a .json file: ${path}`);
  statWithin(absPath, 'artifact data', MAX_ARTIFACT_DATA_BYTES);
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(absPath, 'utf8'));
  } catch (err) {
    throw new ArtifactInputError(`${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof data !== 'object' || data === null) {
    throw new ArtifactInputError(`${path} must hold a JSON object or list`);
  }
  return { absPath, data };
}

interface Followed {
  chatId: string;
  artifactId: string;
  absPath: string;
}

export interface ArtifactDataFollowerOptions {
  /** Where the followed pages are kept. */
  file: string;
  rootsOf: (chatId: string) => ChatFileRoots | undefined;
  serverApi: ServerApiRpc;
  logger: { error: (obj: object, msg: string) => void };
  pollMs?: number;
  retryMs?: number;
}

export class ArtifactDataFollower {
  /** By artifact id: a page has one data file. */
  private readonly followed = new Map<string, Followed>();
  private readonly stops = new Map<string, () => void>();
  private readonly retries = new Map<string, NodeJS.Timeout>();

  constructor(private readonly opts: ArtifactDataFollowerOptions) {
    for (const f of readJson<Followed[]>(opts.file) ?? []) {
      this.watch(f);
      // It may have changed while the host was stopped; the link is not up yet.
      this.later(f);
    }
  }

  /** Sends the page its data, and again at each change from now on. */
  async follow(page: Followed, data: unknown): Promise<void> {
    await this.put(page, data);
    this.watch(page);
    this.keep();
  }

  private drop(artifactId: string): void {
    if (!this.followed.has(artifactId)) return;
    this.unwatch(artifactId);
    this.keep();
  }

  close(): void {
    for (const id of [...this.followed.keys()]) this.unwatch(id);
  }

  private keep(): void {
    writeJsonAtomic(this.opts.file, [...this.followed.values()]);
  }

  private unwatch(artifactId: string): void {
    this.stops.get(artifactId)?.();
    this.stops.delete(artifactId);
    this.followed.delete(artifactId);
    clearTimeout(this.retries.get(artifactId));
    this.retries.delete(artifactId);
  }

  private watch(page: Followed): void {
    this.unwatch(page.artifactId);
    this.followed.set(page.artifactId, page);
    const changed = (now: { mtimeMs: number }): void => {
      // 0: the file is not there, as in the moment a script replaces it.
      if (now.mtimeMs > 0) void this.send(page);
    };
    // Polled, not `fs.watch`: a file replaced by a rename is still the one followed.
    watchFile(page.absPath, { interval: this.opts.pollMs ?? POLL_MS, persistent: false }, changed);
    this.stops.set(page.artifactId, () => unwatchFile(page.absPath, changed));
  }

  private async send(page: Followed): Promise<void> {
    const { chatId, artifactId, absPath } = page;
    clearTimeout(this.retries.get(artifactId));
    try {
      const roots = this.opts.rootsOf(chatId);
      if (roots === undefined) {
        this.drop(artifactId);
        return;
      }
      await this.put(page, readArtifactData(roots, absPath).data);
    } catch (err) {
      this.opts.logger.error({ err, chatId, artifactId, absPath }, 'artifact data not sent');
      // The file will be written again; the server has to be asked again.
      if (err instanceof ArtifactInputError || !this.followed.has(artifactId)) return;
      this.later(page);
    }
  }

  private later(page: Followed): void {
    const again = setTimeout(() => void this.send(page), this.opts.retryMs ?? RETRY_MS);
    again.unref();
    this.retries.set(page.artifactId, again);
  }

  private async put({ chatId, artifactId }: Followed, data: unknown): Promise<void> {
    const ans = await this.opts.serverApi({
      method: 'PUT',
      path: `/api/chats/${encodeURIComponent(chatId)}/artifacts/${artifactId}/data`,
      body: { data },
    });
    if (ans.status >= 400) {
      throw new Error(
        `the server refused the page's data (${ans.status}): ${JSON.stringify(ans.body)}`,
      );
    }
  }
}
