// Reading a file another version of Patch may have written. What this version can use is kept and the rest is
// dropped, one value at a time, so no saved preference can stop the server. What was dropped is logged, and the
// file as it was is kept beside it as `<name>.unread`.

import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import type { z } from 'zod';

type Path = readonly (string | number)[];
type Holder = Record<string | number, unknown>;

const isHolder = (v: unknown): v is Holder => typeof v === 'object' && v !== null;
const keyOf = (path: Path): string => JSON.stringify(path);

/** What holds the value at `path`, or undefined when something on the way there is gone. */
function holderOf(root: unknown, path: Path): Holder | undefined {
  let at: unknown = root;
  for (const step of path.slice(0, -1)) at = isHolder(at) ? at[step] : undefined;
  return isHolder(at) ? at : undefined;
}

function valueAt(root: unknown, path: Path): unknown {
  return path.length === 0 ? root : holderOf(root, path)?.[path.at(-1)!];
}

/** Delete from `raw` every key `issues` says its schema does not have; returns their dotted paths. */
function dropUnknownKeys(raw: unknown, issues: readonly z.ZodIssue[]): string[] {
  return issues.flatMap((issue) => {
    if (issue.code !== 'unrecognized_keys') return [];
    const holder = valueAt(raw, issue.path) as Holder;
    return issue.keys.map((key) => {
      delete holder[key];
      return [...issue.path, key].join('.');
    });
  });
}

/** A key a release retired, or a newer one added, is no reason to refuse a file whose values must all be right. */
export function parseKnownKeys<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown): T {
  dropUnknownKeys(raw, schema.safeParse(raw).error?.issues ?? []);
  return schema.parse(raw);
}

/**
 * `raw` with everything `schema` refuses taken out. A wrong value takes its value in `defaults`, or goes; one
 * that may not be absent takes what holds it with it. Undefined when nothing is left.
 */
function prune<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  raw: unknown,
  defaults: unknown,
  wrong: string[],
  unknown: string[],
): T | undefined {
  const filled = new Set<string>();
  for (;;) {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    const { issues } = parsed.error;
    unknown.push(...dropUnknownKeys(raw, issues));
    const paths = new Map(
      issues.filter((i) => i.code !== 'unrecognized_keys').map((i) => [keyOf(i.path), i.path]),
    );
    const lists = new Set<unknown[]>();
    for (const path of paths.values()) {
      if (path.length === 0) return undefined;
      const holder = holderOf(raw, path);
      // Something above it went in this same pass.
      if (holder === undefined) continue;
      const fallback = valueAt(defaults, path);
      if (fallback !== undefined && !filled.has(keyOf(path))) {
        filled.add(keyOf(path));
        if (path.at(-1)! in holder) wrong.push(path.join('.'));
        holder[path.at(-1)!] = structuredClone(fallback);
        continue;
      }
      const gone = path.at(-1)! in holder ? path : path.slice(0, -1);
      if (gone.length === 0) return undefined;
      wrong.push(gone.join('.'));
      const from = holderOf(raw, gone)!;
      delete from[gone.at(-1)!];
      // Closed up once the pass is over, so the other paths in it still name the items they did.
      if (Array.isArray(from)) lists.add(from);
    }
    for (const list of lists) {
      const kept = list.filter(() => true);
      list.length = 0;
      for (const item of kept) list.push(item);
    }
  }
}

/** What the file holds that this version can use; undefined when there is no file, or nothing in it can be used. */
export function readSaved<T>(
  path: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  logger: Pick<Logger, 'warn' | 'error'> | undefined,
  defaults?: unknown,
): T | undefined {
  if (!existsSync(path)) return undefined;
  const wrong: string[] = [];
  const unknown: string[] = [];
  let read: T | undefined;
  let err: string | undefined;
  try {
    read = prune(schema, JSON.parse(readFileSync(path, 'utf8')), defaults, wrong, unknown);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    err = e.message;
  }
  if (unknown.length > 0)
    logger?.warn({ path, keys: unknown }, 'saved file: ignoring keys this server does not have');
  if (read === undefined || wrong.length > 0) {
    copyFileSync(path, `${path}.unread`);
    logger?.error(
      { path, kept: `${path}.unread`, ...(read === undefined ? { err } : { dropped: wrong }) },
      read === undefined
        ? 'saved file: nothing in it can be read; starting without it'
        : 'saved file: some of it cannot be read; starting without that part',
    );
  }
  return read;
}
