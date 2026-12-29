// What a folder's own files run or allow without anyone asking, and whether outside content may have changed
// it (spec/04 § Folder trust).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import { writeFileAtomicSync } from './atomicWrite.js';
import { real } from './realPlace.js';

const MCP = '.mcp.json';
/** Every provider's, since whichever starts next in the folder loads its own. */
const CONFIG = [
  MCP,
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/hooks',
  '.codex/config.toml',
  '.codex/hooks.json',
  '.codex/rules',
  '.gemini/settings.json',
];
/** Stands for every folder not named, once what was noted of them is lost: none stands as it did. */
const EVERY = '*';
/** A larger file is known by its size and when it last changed, a time no program can set back. */
const MAX_READ_BYTES = 1_000_000;

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function filesAt(path: string): string[] {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return isFile(path) ? [path] : [];
  // A linked folder inside is not followed, so a link back up is no loop.
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const at = join(path, entry.name);
    if (entry.isDirectory()) return filesAt(at);
    return isFile(at) ? [at] : [];
  });
}

/** Trust is asked on every state frame, so nothing throws: what cannot be read stands differently from when it could. */
const unreadable = (err: unknown): string =>
  `unreadable: ${(err as NodeJS.ErrnoException).code ?? String(err)}`;

function contentOf(path: string): string {
  try {
    const { size, ctimeMs } = statSync(path);
    return size > MAX_READ_BYTES ? `${size}:${ctimeMs}` : readFileSync(path, 'utf8');
  } catch (err) {
    return unreadable(err);
  }
}

/** The files of `dir` that a file in `from` names: the script a settings file runs, or one that script loads. */
function namedIn(text: string, from: string, dir: string): string[] {
  const words =
    text
      .replace(/\$HOME\b|\$\{HOME\}|(?<![\w@./~-])~(?=\/)/g, () => real(homedir()))
      .replace(/\$(\{?\w+\}?|\([^()]*\))["']?\/?/g, ' ')
      .match(/[\w@.~/-]+/g) ?? [];
  return [...new Set(words)]
    .flatMap((word) => [resolve(dir, word), resolve(from, word)])
    .filter((path) => !relative(dir, path).startsWith('..'))
    .filter(isFile);
}

function fingerprint(dir: string): string {
  try {
    return hashOfConfig(dir);
  } catch (err) {
    return unreadable(err);
  }
}

function hashOfConfig(dir: string): string {
  // The home folder's others are the user's own settings, which no folder's trust decides.
  const names = dir === homedir() ? [MCP] : CONFIG;
  const files = new Set(names.flatMap((name) => filesAt(join(dir, name))));
  const read = new Map<string, string>();
  // A file named by one that is read joins the set, and so is read in its turn.
  for (const path of files) {
    const text = contentOf(path);
    read.set(path, text);
    for (const named of namedIn(text, dirname(path), dir)) files.add(named);
  }
  return createHash('sha256')
    .update(JSON.stringify([...read].sort()))
    .digest('hex');
}

/**
 * How each folder's config stood before restricted work began on this host. Such work may write to any
 * folder, so one that stands differently afterwards is held until a person accepts it. It is on disk because
 * the work outlives the host process.
 */
export class FolderConfigHolds {
  private readonly before: Map<string, string>;
  private running = 0;

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
    private readonly onHeld: () => void,
  ) {
    this.before = this.read();
  }

  /** Restricted work is about to start, or is found still running. Call what is returned once it has ended. */
  begin(folders: Iterable<string>): () => void {
    for (const dir of new Set(folders)) {
      if (this.was(dir) === undefined && existsSync(dir)) this.before.set(dir, fingerprint(dir));
    }
    this.save();
    this.running += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.running -= 1;
      if (this.running === 0) this.settle();
    };
  }

  /** Whether any of these folders stands differently from before restricted work. */
  held(folders: string[]): boolean {
    return folders.some((dir) => this.changed(dir));
  }

  /** A person takes these folders as they stand now. */
  accept(folders: string[]): void {
    const known = folders.filter((dir) => this.was(dir) !== undefined);
    for (const dir of known) this.before.set(dir, fingerprint(dir));
    if (known.length > 0) this.save();
  }

  private was(dir: string): string | undefined {
    return this.before.get(dir) ?? this.before.get(EVERY);
  }

  private changed(dir: string): boolean {
    const was = this.was(dir);
    return was !== undefined && was !== fingerprint(dir);
  }

  private settle(): void {
    const held = [...this.before.keys()].filter((dir) => this.changed(dir));
    // What a person took since the note was lost is told from the rest by being named.
    if (!this.before.has(EVERY)) {
      for (const dir of [...this.before.keys()]) if (!held.includes(dir)) this.before.delete(dir);
    }
    this.save();
    if (held.length === 0) return;
    this.logger.warn(
      { folders: held },
      "a folder's own settings changed while outside content was at work: they are not loaded until a person trusts the folder",
    );
    this.onHeld();
  }

  private save(): void {
    writeFileAtomicSync(this.path, JSON.stringify(Object.fromEntries(this.before)));
  }

  private read(): Map<string, string> {
    if (!existsSync(this.path)) return new Map();
    try {
      const text = readFileSync(this.path, 'utf8');
      return new Map(Object.entries(z.record(z.string(), z.string()).parse(JSON.parse(text))));
    } catch (err) {
      this.logger.error(
        { err, path: this.path },
        `${this.path} cannot be read, so no folder's own settings are loaded until a person trusts it again`,
      );
      return new Map([[EVERY, '']]);
    }
  }
}
