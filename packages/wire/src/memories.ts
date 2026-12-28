// Claude Code's memory files, shared by every host (spec/02 § Memories).
//
// Each memory is one markdown file with a frontmatter block (name, description,
// type). The server holds them all; a host writes them into its own Claude
// project folders and reports what Claude Code writes there. What this module
// owns is what both ends must agree on: how a file reads, which project it
// belongs to, and the frames that carry changes.

import { z } from 'zod';

/** The scope of a memory that belongs to the user rather than to a project. */
export const ACCOUNT_MEMORY_SCOPE = 'account';

/** Types that describe the user, not a project: kept once for the account. */
const ACCOUNT_MEMORY_TYPES: ReadonlySet<string> = new Set(['user', 'feedback']);

const FRONTMATTER_BLOCK = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;
const FRONTMATTER_HEAD = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)(?:\r?\n)*/;

/** A file's `name`, `description` and `type` from its frontmatter; a missing field is ''. */
export function parseMemoryFile(text: string): {
  name: string;
  description: string;
  memoryType: string;
} {
  const fields = { name: '', description: '', memoryType: '' };
  const match = FRONTMATTER_BLOCK.exec(text);
  if (!match) return fields;
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const kv = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    const v = (value ?? '').trim();
    if (key === 'name') fields.name = v;
    else if (key === 'description') fields.description = v;
    else if (key === 'type') fields.memoryType = v;
  }
  return fields;
}

/**
 * A file split into its frontmatter and its body. `head` is everything up to
 * where the body starts, byte for byte, so `head + body` writes an edit that
 * leaves the frontmatter as it was.
 */
export function splitMemoryFile(text: string): { head: string; body: string } {
  const match = FRONTMATTER_HEAD.exec(text);
  if (!match) return { head: '', body: text };
  return { head: match[0], body: text.slice(match[0].length) };
}

/** A file with its body replaced and its frontmatter kept. */
export function withMemoryBody(text: string, body: string): string {
  const { head } = splitMemoryFile(text);
  const sep = head !== '' && !head.endsWith('\n') && body !== '' ? '\n' : '';
  return head + sep + body;
}

/** `git@github.com:Org/Repo.git` and `https://github.com/org/repo` are the same repository. */
export function normaliseRemote(url: string): string | null {
  const trimmed = url.trim();
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(trimmed);
  const web = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(trimmed);
  const [host, path] = scp ? [scp[1], scp[2]] : web ? [web[1], web[2]] : [undefined, undefined];
  if (host === undefined || path === undefined) return null;
  const repo = path.replace(/\/+$/, '').replace(/\.git$/, '');
  return repo === '' ? null : `${host}/${repo}`.toLowerCase();
}

/** The project a folder's memories belong to: its git origin, else the folder's own name. */
export function memoryProjectKey(origin: string | null, folder: string): string {
  const remote = origin === null ? null : normaliseRemote(origin);
  if (remote !== null) return remote;
  const segments = folder.split(/[\\/]/).filter((s) => s !== '');
  return segments.at(-1) ?? folder;
}

/** Where a memory of this type lives: the account for the user's own, else the project. */
export function memoryScope(memoryType: string, project: string): string {
  return ACCOUNT_MEMORY_TYPES.has(memoryType) ? ACCOUNT_MEMORY_SCOPE : project;
}

/** A path-safe file name: no separator, no climb, no control character, markdown, and not the index. */
export function isMemoryFileName(file: string): boolean {
  return /^[^/\\\p{Cc}]+\.md$/u.test(file) && file !== 'MEMORY.md' && !file.startsWith('.');
}

/** One memory as it is stored and carried: the whole file, and where it stands. */
export const MemoryChange = z
  .object({
    id: z.string().min(1),
    scope: z.string().min(1),
    file: z.string().min(1),
    text: z.string(),
    /** Counts this memory's changes, so a surface can tell it has the latest. */
    rev: z.number().int().positive(),
    /** Set on a memory that was removed; its text is then empty. */
    deleted: z.boolean().optional(),
    /** The host and local file this was created from, so that host can take its id (and name, if it was changed). */
    from: z
      .object({ hostId: z.string().min(1), project: z.string().min(1), file: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type MemoryChange = z.infer<typeof MemoryChange>;

/**
 * Server → host: memories that changed. A reply to `host.memory_sync` arrives
 * in batches, the last with `done`; a change made while the host is linked
 * arrives alone, with `done` and no `scope`. `seq` is the server's position
 * after the batch: the host asks for what came after it next time.
 */
export const MemoryChangesEvent = z
  .object({
    type: z.literal('memory.changes'),
    seq: z.number().int().nonnegative(),
    entries: z.array(MemoryChange),
    done: z.boolean(),
    /** Echoes the `scope` the sync asked for. */
    scope: z.string().min(1).optional(),
  })
  .strict();
export type MemoryChangesEvent = z.infer<typeof MemoryChangesEvent>;

/**
 * Host → server: send me what changed after `since`, or (with `scope`) every
 * memory of that scope: asked when a chat first starts in a project this host
 * holds no memories for.
 */
export const HostMemorySyncEvent = z
  .object({
    type: z.literal('host.memory_sync'),
    hostId: z.string().min(1),
    since: z.number().int().nonnegative(),
    scope: z.string().min(1).optional(),
  })
  .strict();
export type HostMemorySyncEvent = z.infer<typeof HostMemorySyncEvent>;

/**
 * Host → server: what Claude Code wrote in one project's memory folder since
 * the host last reported it. A file naming an `id` edits that memory; one that
 * does not is new (the server keeps both when the name is taken). `del` lists
 * ids whose files are gone.
 */
export const HostMemoryUpEvent = z
  .object({
    type: z.literal('host.memory_up'),
    hostId: z.string().min(1),
    /** The project key of the folder the files were found in. */
    project: z.string().min(1),
    put: z.array(
      z
        .object({ id: z.string().min(1).optional(), file: z.string().min(1), text: z.string() })
        .strict(),
    ),
    del: z.array(z.string().min(1)),
  })
  .strict();
export type HostMemoryUpEvent = z.infer<typeof HostMemoryUpEvent>;

/** Server → surfaces: the memories changed, so a list on screen is out of date. */
export const MemoriesChangedEvent = z.object({ type: z.literal('memories.changed') }).strict();
export type MemoriesChangedEvent = z.infer<typeof MemoriesChangedEvent>;

/** One memory as the Memories page lists it: no text. */
export const MemorySummary = z
  .object({
    id: z.string().min(1),
    scope: z.string().min(1),
    file: z.string().min(1),
    name: z.string(),
    description: z.string(),
    memoryType: z.string(),
    updatedAt: z.number(),
  })
  .strict();
export type MemorySummary = z.infer<typeof MemorySummary>;

export const MemoryList = z
  .object({
    entries: z.array(MemorySummary),
    /** Memories matching the filters, of which `entries` is one page. */
    total: z.number().int().nonnegative(),
    /** Every scope that holds a memory, for the project filter. */
    scopes: z.array(
      z.object({ scope: z.string().min(1), count: z.number().int().positive() }).strict(),
    ),
  })
  .strict();
export type MemoryList = z.infer<typeof MemoryList>;

export const MemoryDetail = MemorySummary.extend({ body: z.string() }).strict();
export type MemoryDetail = z.infer<typeof MemoryDetail>;
