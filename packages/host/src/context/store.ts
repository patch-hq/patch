// Where the text a chat's agent was handed is kept (BUILD-PLAN § 2, "Keeping it cheap").
//
// Content-addressed: text is written once under its sha256, so a CLAUDE.md read by a thousand
// chats is one file. A chat holds references to the blobs its manifests name; a blob nobody
// references is removed by `gc`. An unedited Patch default is never put here at all (the manifest
// item names the catalogue entry instead), which is why callers `put` only text that is not in the
// catalogue.
//
// The index (who references what) is derived data: the manifests themselves live in the chat's
// record. A damaged index is set aside and logged loudly, and the store starts empty. It never
// takes the host down, and it never serves a blob the chat does not hold.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { writeFileAtomicSync } from '../atomicWrite.js';

/** How many judge rulings a chat keeps the stored render of (BUILD-PLAN § 2, defaults open to change). */
export const JUDGE_RULINGS_KEPT = 20;

/** One stored judge ruling: what it was asked, by reference (the history file is rebuilt from the chat's record). */
export interface JudgeRulingRecord {
  /** Unique within the chat. */
  id: string;
  at: number;
  model: string;
  strictness: string;
  /** sha256 of the rendered prompt, held as a blob; null when it could not be kept (`error` says why). */
  promptHash: string | null;
  promptBytes: number;
  error?: string;
  /** The tools the judge had, by name. */
  tools: string[];
  /** The history file is not stored: Patch builds it deterministically from the chat's record up to `throughSeq`. */
  history: { chatId: string; throughSeq: number } | null;
}

interface ChatRefs {
  /** The hash of the last manifest emitted for the chat, so an unchanged capture is not emitted again. */
  lastManifest?: string;
  /** Every blob any of the chat's manifests names. */
  manifestBlobs: string[];
  judge: JudgeRulingRecord[];
}

interface Index {
  version: 1;
  chats: Record<string, ChatRefs>;
}

const HASH = /^[0-9a-f]{64}$/;

export const sha256 = (data: string | Buffer): string =>
  createHash('sha256').update(data).digest('hex');

export class ContextStore {
  private readonly blobsDir: string;
  private readonly indexPath: string;
  private index: Index;

  constructor(
    dir: string,
    private readonly logger: Logger,
  ) {
    this.blobsDir = join(dir, 'blobs');
    this.indexPath = join(dir, 'index.json');
    this.index = this.load();
  }

  private load(): Index {
    if (!existsSync(this.indexPath)) return { version: 1, chats: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, 'utf8')) as Index;
      if (parsed.version !== 1 || typeof parsed.chats !== 'object' || parsed.chats === null) {
        throw new Error('not a context index');
      }
      return parsed;
    } catch (err) {
      // Derived data: set it aside so nothing is lost, say so, and carry on without it.
      const aside = `${this.indexPath}.corrupt-${Date.now()}`;
      try {
        renameSync(this.indexPath, aside);
      } catch {
        // The file is as unusable as it was; the log line below is the record.
      }
      this.logger.error(
        { err: (err as Error).message, aside },
        'context store: the index is damaged; starting with no references (stored text will be collected)',
      );
      return { version: 1, chats: {} };
    }
  }

  private save(): void {
    writeFileAtomicSync(this.indexPath, JSON.stringify(this.index));
  }

  private blobPath(hash: string): string {
    return join(this.blobsDir, hash);
  }

  private refs(chatId: string): ChatRefs {
    return (this.index.chats[chatId] ??= { manifestBlobs: [], judge: [] });
  }

  /** Store `text` once under its hash. */
  put(text: string | Buffer): { hash: string; bytes: number } {
    const data = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
    const hash = sha256(data);
    const path = this.blobPath(hash);
    if (!existsSync(path)) writeFileAtomicSync(path, data);
    return { hash, bytes: data.length };
  }

  /** The bytes under `hash`, or null when this host does not hold them. */
  read(hash: string): Buffer | null {
    if (!HASH.test(hash)) return null;
    const path = this.blobPath(hash);
    return existsSync(path) ? readFileSync(path) : null;
  }

  /** Whether `chatId` holds a reference to `hash`: the only blobs served for a chat. */
  holds(chatId: string, hash: string): boolean {
    const refs = this.index.chats[chatId];
    if (!refs) return false;
    return refs.manifestBlobs.includes(hash) || refs.judge.some((j) => j.promptHash === hash);
  }

  lastManifest(chatId: string): string | undefined {
    return this.index.chats[chatId]?.lastManifest;
  }

  /** A manifest was emitted: remember its hash and keep the blobs it names. */
  recordManifest(chatId: string, manifestHash: string, blobs: readonly string[]): void {
    const refs = this.refs(chatId);
    refs.lastManifest = manifestHash;
    for (const b of blobs) if (!refs.manifestBlobs.includes(b)) refs.manifestBlobs.push(b);
    this.save();
  }

  /** Keep a judge ruling; the oldest beyond `JUDGE_RULINGS_KEPT` is let go (collected by `gc`). */
  addJudge(chatId: string, ruling: JudgeRulingRecord): void {
    const refs = this.refs(chatId);
    refs.judge.push(ruling);
    if (refs.judge.length > JUDGE_RULINGS_KEPT) {
      refs.judge.splice(0, refs.judge.length - JUDGE_RULINGS_KEPT);
    }
    this.save();
    this.gc();
  }

  judgeRulings(chatId: string): readonly JudgeRulingRecord[] {
    return this.index.chats[chatId]?.judge ?? [];
  }

  /** The chat is gone: let go of everything it held. */
  release(chatId: string): void {
    if (!(chatId in this.index.chats)) return;
    delete this.index.chats[chatId];
    this.save();
    this.gc();
  }

  /** How many chats (and judge rulings) reference `hash`. */
  refCount(hash: string): number {
    let n = 0;
    for (const refs of Object.values(this.index.chats)) {
      n += refs.manifestBlobs.filter((b) => b === hash).length;
      n += refs.judge.filter((j) => j.promptHash === hash).length;
    }
    return n;
  }

  /** Remove every blob nothing references. Returns how many went. */
  gc(): number {
    if (!existsSync(this.blobsDir)) return 0;
    const live = new Set<string>();
    for (const refs of Object.values(this.index.chats)) {
      for (const b of refs.manifestBlobs) live.add(b);
      for (const j of refs.judge) if (j.promptHash !== null) live.add(j.promptHash);
    }
    let removed = 0;
    for (const name of readdirSync(this.blobsDir)) {
      if (!HASH.test(name) || live.has(name)) continue;
      const path = this.blobPath(name);
      try {
        if (statSync(path).isFile()) {
          rmSync(path, { force: true });
          removed += 1;
        }
      } catch (err) {
        this.logger.warn({ hash: name, err: (err as Error).message }, 'context store: gc failed');
      }
    }
    return removed;
  }

  /** Every blob on disk, for tests. */
  blobCount(): number {
    return existsSync(this.blobsDir)
      ? readdirSync(this.blobsDir).filter((n) => HASH.test(n)).length
      : 0;
  }
}
