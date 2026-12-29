// The JSON file a page was published with (spec/14 § Artifacts — Live data). Whatever writes it (the
// agent's own edit, a script it runs), the server is sent the new contents, and every open copy of
// the page shows them. The pages followed are kept on disk, so a host restart carries on.

import { unwatchFile, watchFile } from 'node:fs';
import type { ServerApiRpc } from './accountsClient.js';
import {
  ArtifactInputError,
  ownFile,
  pinFile,
  readPinned,
  type ChatFileRoots,
} from './chatFiles.js';
import { readJson, writeJsonAtomic } from './turnDir.js';

export const MAX_ARTIFACT_DATA_BYTES = 1024 * 1024;
const POLL_MS = 500;
const RETRY_MS = 10_000;
/** A file still unreadable after this was not caught half written. */
const BROKEN_MS = 5_000;

/** A page's data file inside the chat's own folders, read and checked. */
export function readArtifactData(
  roots: ChatFileRoots,
  path: string,
): { absPath: string; data: unknown } {
  if (!/\.json$/i.test(path)) throw new ArtifactInputError(`data must be a .json file: ${path}`);
  const limit = { label: 'artifact data', max: MAX_ARTIFACT_DATA_BYTES };
  const file = ownFile(roots, pinFile(roots, path, limit));
  const text = readPinned(file).toString('utf8');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // The parser's own words quote the file, and a chat is told these as Patch's.
    throw new ArtifactInputError(`${path} is not valid JSON`);
  }
  if (typeof data !== 'object' || data === null) {
    throw new ArtifactInputError(`${path} must hold a JSON object or list`);
  }
  return { absPath: file.absPath, data };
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
  /** What the page shows is about to change with its file. */
  changing: (chatId: string, artifactId: string) => void;
  logger: { error: (obj: object, msg: string) => void };
  pollMs?: number;
  retryMs?: number;
  brokenMs?: number;
}

export class ArtifactDataFollower {
  /** By artifact id: a page has one data file. */
  private readonly followed = new Map<string, Followed>();
  private readonly stops = new Map<string, () => void>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  /** Pages whose file cannot be read, and what the chat has been told of it. */
  private readonly broken = new Map<string, string | null>();

  constructor(private readonly opts: ArtifactDataFollowerOptions) {
    for (const f of readJson<Followed[]>(opts.file) ?? []) {
      this.watch(f);
      // It may have changed while the host was stopped; the link is not up yet.
      this.later(f);
    }
  }

  /** Sends the page its data, and again at each change from now on. */
  async follow(page: Followed, data: unknown): Promise<void> {
    await this.put(page, { data });
    this.broken.delete(page.artifactId);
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
      this.opts.changing(chatId, artifactId);
      const { data } = readArtifactData(roots, absPath);
      this.broken.delete(artifactId);
      await this.put(page, { data });
    } catch (err) {
      this.opts.logger.error({ err, chatId, artifactId, absPath }, 'artifact data not sent');
      if (!this.followed.has(artifactId)) return;
      if (err instanceof ArtifactInputError) await this.noteBroken(page, err.message);
      else this.later(page);
    }
  }

  private async noteBroken(page: Followed, why: string): Promise<void> {
    const told = this.broken.get(page.artifactId);
    if (told === undefined) {
      this.broken.set(page.artifactId, null);
      this.later(page, this.opts.brokenMs ?? BROKEN_MS);
    } else if (told !== why) {
      await this.put(page, { broken: why }).then(
        () => this.broken.set(page.artifactId, why),
        () => this.later(page),
      );
    }
  }

  private later(page: Followed, ms = this.opts.retryMs ?? RETRY_MS): void {
    const again = setTimeout(() => void this.send(page), ms);
    again.unref();
    this.retries.set(page.artifactId, again);
  }

  private async put(
    { chatId, artifactId }: Followed,
    body: { data: unknown } | { broken: string },
  ): Promise<void> {
    const ans = await this.opts.serverApi({
      method: 'PUT',
      path: `/api/chats/${encodeURIComponent(chatId)}/artifacts/${artifactId}/data`,
      body,
    });
    if (ans.status >= 400) {
      throw new Error(
        `the server refused the page's data (${ans.status}): ${JSON.stringify(ans.body)}`,
      );
    }
  }
}
