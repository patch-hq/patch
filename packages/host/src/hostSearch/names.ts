// Name search: the files under a root, listed once per surface session and
// ranked against each keystroke. The list is never kept beyond its session —
// agents also write through a shell, so a long-lived one would go stale unseen.

import { dirname, isAbsolute, relative } from 'node:path';
import { Best, scorePath } from './fuzzy.js';
import { rgLines } from './rg.js';
import { unitArgs, type StagedPlan, type Unit, type Where } from './units.js';

/** How many paths a name search answers with, of files and of folders. */
export const NAME_RESULTS = 100;

/** A host keeps this many name-search sessions; the oldest is dropped for a new one. */
export const MAX_NAME_INDEXES = 4;

/** The most paths a listing keeps; past it the units still to come are not read and the list is reported as cut short. */
export const MAX_LISTED_PATHS = 200_000;
/** How long a listing may run before rg is stopped. */
export const LIST_TIMEOUT_MS = 30_000;
/** Units read ahead of the one being collected; bounds how much a listing holds at once. */
const READ_AHEAD = 4;

/** A list of paths and the same lower-cased, which is what ranking reads. */
interface Names {
  readonly paths: string[];
  readonly lower: string[];
}

/** The files of a root as far as they are listed, which grows until `done`. */
export class NameIndex implements Names {
  readonly paths: string[] = [];
  readonly lower: string[] = [];
  /** The listing stopped at a limit: names beyond it cannot be found. */
  capped = false;
  /** Every unit has been read. */
  done = false;
  private readonly folderNames: Names = { paths: [], lower: [] };
  private readonly folderSeen = new Set<string>();
  private foldersFrom = 0;
  private readonly watchers = new Set<() => void>();

  append(paths: readonly string[]): void {
    if (paths.length === 0) return;
    for (const path of paths) {
      this.paths.push(path);
      this.lower.push(path.toLowerCase());
    }
    this.notify();
  }

  finish(capped: boolean): void {
    this.capped = capped;
    this.done = true;
    this.notify();
  }

  /** Calls `fn` whenever the list grows or ends; returns how to stop. */
  watch(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  /** Every folder that holds a listed file. */
  folders(): Names {
    for (; this.foldersFrom < this.paths.length; this.foldersFrom++) {
      let dir = dirname(this.paths[this.foldersFrom]!);
      for (; dir !== '.' && dir !== '/' && !this.folderSeen.has(dir); dir = dirname(dir)) {
        this.folderSeen.add(dir);
        this.folderNames.paths.push(dir);
        this.folderNames.lower.push(dir.toLowerCase());
      }
    }
    return this.folderNames;
  }

  private notify(): void {
    for (const fn of [...this.watchers]) fn();
  }
}

export interface ListOptions extends Where {
  max?: number;
  timeoutMs?: number;
}

interface Read {
  /** Held back until every unit before this one has been taken. */
  lines: string[];
  /** Whether rg read the whole unit, rather than being stopped at the limit, the deadline or a cancel. */
  complete: Promise<boolean>;
}

/**
 * Lists a plan's units into `index`, in order, as they are read: the unit being taken streams in,
 * later ones wait their turn. A few units are read at a time, so the limit cuts the last units and
 * never an earlier one. Fails when nothing could be read.
 */
export async function fillIndex(
  index: NameIndex,
  plan: StagedPlan,
  signal: AbortSignal,
  opts: ListOptions = {},
): Promise<void> {
  const max = opts.max ?? MAX_LISTED_PATHS;
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? LIST_TIMEOUT_MS);
  const finished = new AbortController();
  const all = AbortSignal.any([signal, deadline, finished.signal]);
  let unreadable = false;
  let cursor = 0;

  const take = (lines: string[]): void => {
    index.append(
      lines.length > max - index.paths.length ? lines.slice(0, max - index.paths.length) : lines,
    );
  };

  const readUnit = (unit: Unit, at: number): Read => {
    const read: Read = { lines: [], complete: Promise.resolve(false) };
    const unitStop = new AbortController();
    let produced = 0;
    read.complete = rgLines(
      ['--files', ...unitArgs(unit, opts)],
      unit.dir,
      (chunk) => {
        const paths = unit.rel === '' ? chunk : chunk.map((line) => `${unit.rel}/${line}`);
        produced += paths.length;
        if (at === cursor) take(paths);
        else for (const path of paths) read.lines.push(path);
        if (produced >= max) unitStop.abort();
      },
      AbortSignal.any([all, unitStop.signal]),
    ).then((code) => {
      // 1 is "nothing to list"; 2 is rg reporting directories it could not read, with the rest still listed.
      if (code !== null && code > 2) throw new Error(`rg --files exited ${code}`);
      unreadable ||= code === 2;
      return code !== null;
    });
    return read;
  };

  let units: Unit[] = [];
  let cut = false;
  let dropped = false;
  try {
    let next = 0;
    const reads: Read[] = [];
    for (let i = 0; !all.aborted; i++) {
      while (i === units.length && next < plan.length) {
        const stage = await plan[next++]!;
        units = [...units, ...stage.units];
        dropped ||= stage.capped;
      }
      if (i === units.length) break;
      for (let j = i; j < Math.min(units.length, i + READ_AHEAD); j++) {
        reads[j] ??= readUnit(units[j]!, j);
      }
      const read = reads[i]!;
      cursor = i;
      take(read.lines);
      read.lines.length = 0;
      cut = !(await read.complete) || index.paths.length >= max;
      if (cut) break;
    }
  } finally {
    finished.abort();
  }
  if (signal.aborted) throw new Error('listing cancelled');
  if (index.paths.length === 0 && deadline.aborted) throw new Error('listing timed out');
  if (index.paths.length === 0 && unreadable) throw new Error('rg --files could not read the root');
  index.finish(cut || dropped);
}

/**
 * Where `first` sits as a path prefix: under the root, or absolute for a project outside it. Null when
 * it is the root or holds it, which leaves nothing to put first.
 */
export function firstPrefix(root: string, first: string | undefined): string | null {
  if (first === undefined) return null;
  const rel = relative(root, first);
  const holding = relative(first, root);
  if (rel === '' || (!holding.startsWith('..') && !isAbsolute(holding))) return null;
  return rel.startsWith('..') || isAbsolute(rel) ? `${first}/` : `${rel}/`;
}

/** The best matches of a growing list, those under `prefix` first however many others match. */
class Ranker {
  private seen = 0;
  private readonly inside = new Best(NAME_RESULTS);
  private readonly outside = new Best(NAME_RESULTS);

  constructor(
    private readonly query: string,
    private readonly prefix: string | null,
  ) {}

  /** Takes what `names` has gained since the last call. */
  update(names: Names): void {
    for (; this.seen < names.paths.length; this.seen++) {
      const score = scorePath(names.lower[this.seen]!, this.query);
      if (score === null) continue;
      const first = this.prefix !== null && names.paths[this.seen]!.startsWith(this.prefix);
      (first ? this.inside : this.outside).add(this.seen, score);
    }
  }

  result(names: Names): { found: string[]; more: boolean } {
    const ranked = [...this.inside.best, ...this.outside.best].slice(0, NAME_RESULTS);
    return {
      found: ranked.map((r) => names.paths[r.index]!),
      more: this.inside.matched + this.outside.matched > ranked.length,
    };
  }
}

export interface NameAnswer {
  files: string[];
  folders?: string[];
  truncated: boolean;
  /** Its files or folders differ from the last answer, or from none at all. */
  changed: boolean;
}

/** One name search against an index that may still be growing; each `answer` takes in what it gained. */
export class NameQuery {
  private readonly files: Ranker;
  private readonly folders: Ranker | null;
  private last: string;

  constructor(
    private readonly index: NameIndex,
    query: string,
    options: { folders: boolean; first: string | null },
  ) {
    const q = query.toLowerCase();
    this.files = new Ranker(q, options.first);
    this.folders = options.folders ? new Ranker(q, options.first) : null;
    this.last = JSON.stringify([[], this.folders ? [] : undefined]);
  }

  answer(): NameAnswer {
    this.files.update(this.index);
    const files = this.files.result(this.index);
    const names = this.folders ? this.index.folders() : null;
    this.folders?.update(names!);
    const dirs = this.folders?.result(names!);
    const key = JSON.stringify([files.found, dirs?.found]);
    const changed = key !== this.last;
    this.last = key;
    return {
      files: files.found,
      ...(dirs ? { folders: dirs.found } : {}),
      truncated: this.index.capped || files.more || (dirs?.more ?? false),
      changed,
    };
  }
}
