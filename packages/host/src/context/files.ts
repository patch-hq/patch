// The user's own files that Claude Code loads into a chat: CLAUDE.md, auto memory, skills.
//
// Claude Code reads these itself, and Patch cannot prove it read the same bytes. So Patch reads the
// same paths at capture time and the manifest says exactly that ("the file when Patch looked").
// A file that is not there is simply not an item; one that is there and cannot be read is an item
// that says why.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { upward } from '../folderTrust.js';
import { discoverSkills } from '../projectSkills.js';
import type { FileRead, SectionFailure } from './manifest.js';

/** Past this a file is not held: it says so rather than keeping a truncated copy. */
export const CONTEXT_FILE_LIMIT_BYTES = 1024 * 1024;

export interface FileSources {
  /** Claude Code's config directory: where the user's CLAUDE.md, skills and memory live. */
  configDir: string;
  cwd: string;
  /** The folder whose own files the run loads; undefined when it loads none. */
  projectFolder: string | undefined;
  /**
   * The chat's own `CLAUDE_CONFIG_DIR` (`~/.patch/chats/<id>/claude`). Claude Code writes and reads
   * auto memory there, not in `configDir`, which only holds what is linked in from the user's own.
   */
  chatConfigDir?: string;
  /** The user's home, for personal skills. */
  home?: string;
  /** Auto memory is switched off for this chat. */
  memoryOff?: boolean;
}

/** `~/.claude` unless `CLAUDE_CONFIG_DIR` says otherwise. */
export const realClaudeConfigDir = (): string =>
  process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');

/** How Claude Code names a folder's project directory. */
export const encodeProjectDir = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-');

type Read = FileRead['result'];

function readText(path: string): Read {
  try {
    const size = statSync(path).size;
    if (size > CONTEXT_FILE_LIMIT_BYTES) {
      return {
        ok: false,
        error: `the file is ${size} bytes, over the ${CONTEXT_FILE_LIMIT_BYTES} Patch keeps`,
      };
    }
    return { ok: true, text: readFileSync(path, 'utf8') };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

/** Whether a path exists. A path that cannot even be checked counts as present, so its read reports why. */
function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (err) {
    return !isMissing(err);
  }
}

export function readUserFiles(src: FileSources): { files: FileRead[]; failures: SectionFailure[] } {
  const files: FileRead[] = [];
  const failures: SectionFailure[] = [];
  const seen = new Set<string>();
  const add = (f: FileRead): void => {
    if (seen.has(f.path)) return;
    seen.add(f.path);
    files.push(f);
  };

  // CLAUDE.md: the user's own, then the folder's and each parent's.
  const userMd = join(src.configDir, 'CLAUDE.md');
  if (exists(userMd)) {
    add({
      path: userMd,
      label: 'CLAUDE.md (user)',
      kind: 'file',
      owner: 'user',
      origin: 'user CLAUDE.md',
      result: readText(userMd),
    });
  }
  for (const dir of src.projectFolder === undefined ? [] : upward(resolve(src.projectFolder))) {
    for (const [rel, what] of [
      ['CLAUDE.md', 'project CLAUDE.md'],
      [join('.claude', 'CLAUDE.md'), 'project CLAUDE.md'],
      ['CLAUDE.local.md', 'local CLAUDE.md'],
    ] as const) {
      const path = join(dir, rel);
      if (!exists(path)) continue;
      add({
        path,
        label: `${rel} (${dir === resolve(src.cwd) ? 'folder' : 'parent'})`,
        kind: 'file',
        owner: 'user',
        origin: what,
        result: readText(path),
      });
    }
  }

  // Auto memory: MEMORY.md and its topic files.
  if (src.memoryOff !== true) {
    const memoryDir = join(
      src.chatConfigDir ?? src.configDir,
      'projects',
      encodeProjectDir(src.cwd),
      'memory',
    );
    try {
      for (const name of readdirSync(memoryDir)
        .filter((n) => n.endsWith('.md'))
        .sort()) {
        const path = join(memoryDir, name);
        add({
          path,
          label: `Memory: ${name}`,
          kind: 'file',
          owner: 'user',
          origin: 'auto memory',
          result: readText(path),
        });
      }
    } catch (err) {
      if (!isMissing(err)) failures.push({ section: 'Auto memory', error: (err as Error).message });
    }
  }

  // Skills Patch itself can find: personal and project. Plugin skills are known by name only.
  try {
    for (const skill of discoverSkills(src.projectFolder, src.home ?? homedir())) {
      add({
        path: skill.file,
        label: skill.name,
        kind: 'skill',
        owner: 'user',
        origin: 'skill',
        result: readText(skill.file),
      });
    }
  } catch (err) {
    failures.push({ section: 'Skills', error: (err as Error).message });
  }
  return { files, failures };
}
