// Claude Code's own files on this host: `settings.json` read and written, a
// skill's frontmatter, and the folder an encoded project name stands for.
//
// They live under the root the host already resolves for Claude Code's OWN
// transcript history (`config.claudeProjectsRoot`): `settings.json` sits in that
// root's parent directory. Reusing the root means the same
// PATCH_CLAUDE_PROJECTS_ROOT test override that sandboxes history reading
// sandboxes this too.
//
// NO FALLBACK: a settings.json write that would leave invalid JSON on disk is
// refused up front.

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { dirname, join } from 'node:path';

export class InvalidSettingsJsonError extends Error {}

/** `~/.claude` (or its test-sandboxed equivalent) from the projects root the host already resolves. */
export function claudeHomeFromProjectsRoot(claudeProjectsRoot: string): string {
  return dirname(claudeProjectsRoot);
}

/** Raw text of `<claudeHome>/settings.json`. Empty string when the host has none. */
export function readClaudeSettingsJson(claudeHome: string): string {
  const path = join(claudeHome, 'settings.json');
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf8');
}

/**
 * Overwrite `<claudeHome>/settings.json` verbatim. Non-empty text must parse
 * as a JSON object — writing malformed config Claude Code would then fail to start
 * against is worse than refusing. Atomic write (temp + fsync + rename), the
 * same discipline `HostStateStore` uses for `host.json`.
 */
export function writeClaudeSettingsJson(claudeHome: string, json: string): void {
  const trimmed = json.trim();
  if (trimmed.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (e) {
      throw new InvalidSettingsJsonError((e as Error).message);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InvalidSettingsJsonError('settings.json must be a JSON object');
    }
  }
  mkdirSync(claudeHome, { recursive: true });
  const path = join(claudeHome, 'settings.json');
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, json, 'utf8');
  const fd = openSync(tmp, 'r');
  fsyncSync(fd);
  closeSync(fd);
  renameSync(tmp, path);
}

/**
 * A frontmatter block: `---` on its own line, the fields (none, for an empty
 * block), then a closing `---` on its own line. LF or CRLF. The closing fence
 * must be its own line so an empty block does not run on into a `---` in the
 * body.
 */
const FRONTMATTER_BLOCK = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;

/**
 * A file's WHOLE frontmatter block as a flat string map, keyed by whatever
 * field names it declares (`description`, `user-invocable`, `argument-hint`,
 * `allowed-tools`, ...) — unlike `parseFrontmatter` above, which only reads
 * the three fields memory files use and renames `type` to `memoryType`. Used
 * for a `SKILL.md`'s frontmatter (`handleSkillsRequest` in `index.ts`), where
 * the set of keys isn't known in advance and every one of them is shown
 * verbatim in the skill's preview panel. Keys may contain hyphens
 * (`user-invocable`); an empty or missing frontmatter block returns `{}`.
 */
export function parseFrontmatterFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const match = FRONTMATTER_BLOCK.exec(text);
  if (!match) return fields;
  let last: string | undefined;
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const kv = /^([a-zA-Z][a-zA-Z0-9-]*):\s*(.*)$/.exec(line);
    if (kv) {
      const [, key, value] = kv;
      last = key!;
      // `>` / `|` (and `>-` etc.) only introduce a block; its text is the
      // indented lines that follow.
      fields[last] = /^[>|][+-]?$/.test((value ?? '').trim()) ? '' : (value ?? '').trim();
    } else if (last && /^\s+\S/.test(line)) {
      // A wrapped value: indented continuation lines fold into one line.
      fields[last] = `${fields[last]} ${line.trim()}`.trim();
    }
  }
  return fields;
}

/**
 * Does the real path segment `real` encode to `encoded`? Claude Code names a
 * project's directory by turning every character that is not a letter or digit
 * into `-` (older builds kept `.` and `_`), so an encoded `-` stands for any
 * non-alphanumeric character and every other character stands for itself.
 */
function segmentMatches(real: string, encoded: string): boolean {
  if (real.length !== encoded.length) return false;
  for (let i = 0; i < real.length; i++) {
    const r = real[i]!;
    const e = encoded[i]!;
    if (r === e) continue;
    if (e === '-' && !/[A-Za-z0-9]/.test(r)) continue;
    return false;
  }
  return true;
}

/**
 * The folder on this host that Claude Code's encoded project name stands
 * for, or undefined when no existing directory encodes to it.
 *
 * The encoding is lossy (`/`, `.` and `-` all become `-`), so it is resolved
 * against the disk rather than decoded: starting at `/`, try every child
 * directory whose name matches a prefix of what is left, and backtrack when a
 * branch runs out. Where two real folders encode alike, the one with the
 * longer name at the first point they differ wins. `readdir` is cached through `cache`, so one
 * listing resolving many projects under the same home reads each directory
 * once.
 */
export function resolveProjectDir(
  encoded: string,
  cache: Map<string, string[]> = new Map(),
  fsRoot = '/',
): string | undefined {
  if (!encoded.startsWith('-')) return undefined;
  const childDirs = (dir: string): string[] => {
    const hit = cache.get(dir);
    if (hit) return hit;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const dirs: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        dirs.push(entry.name);
      } else if (entry.isSymbolicLink()) {
        try {
          if (statSync(join(dir, entry.name)).isDirectory()) dirs.push(entry.name);
        } catch {
          // A dangling link is not a folder a project can live in.
        }
      }
    }
    // Longest name first, so where two real folders encode the same (`a-b`
    // beside `a/b`) the answer is the same on every read, and it is the one
    // needing the fewest guesses about which `-` was a separator.
    dirs.sort((a, b) => b.length - a.length || a.localeCompare(b));
    cache.set(dir, dirs);
    return dirs;
  };
  const walk = (dir: string, rest: string): string | undefined => {
    if (rest === '') return dir;
    for (const name of childDirs(dir)) {
      if (name.length > rest.length) continue;
      if (!segmentMatches(name, rest.slice(0, name.length))) continue;
      if (name.length === rest.length) return join(dir, name);
      if (rest[name.length] !== '-') continue;
      const found = walk(join(dir, name), rest.slice(name.length + 1));
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return walk(fsRoot, encoded.slice(1));
}
