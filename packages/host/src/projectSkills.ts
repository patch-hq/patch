import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { prompts, type PromptStore } from './promptStore.js';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseFrontmatterFields } from './claudeSettings.js';
import { upward } from './folderTrust.js';

export interface FoundSkill {
  name: string;
  file: string;
  description: string;
}

/**
 * Every `.claude/skills` directory a chat in `folder` can draw on, nearest
 * first: the folder's own, then each ancestor's (a chat in `projects/app`
 * still sees the repo root's skills), then the host's `~/.claude/skills`.
 * With no `folder` (`projectFolder`), the host's alone.
 */
export function skillDirs(
  folder: string | undefined,
  home = process.env['HOME'] ?? homedir(),
): string[] {
  const dirs =
    folder === undefined
      ? []
      : upward(resolve(folder)).map((dir) => join(dir, '.claude', 'skills'));
  dirs.push(join(home, '.claude', 'skills'));
  return [...new Set(dirs)];
}

/**
 * The skills a chat in `folder` can invoke: see `skillDirs` for where they come
 * from (a name in more than one resolves to the nearest). Read off disk on EVERY call — there is deliberately no cache, so
 * a renamed or new skill is seen on the very next turn. Symlinks are followed.
 */
export function discoverSkills(
  folder: string | undefined,
  home = process.env['HOME'] ?? homedir(),
): FoundSkill[] {
  const found = new Map<string, FoundSkill>();
  for (const { name, file } of skillFiles(folder, home)) {
    if (found.has(name)) continue;
    let description = '';
    try {
      description = parseFrontmatterFields(readFileSync(file, 'utf8'))['description'] ?? '';
    } catch {
      continue;
    }
    found.set(name, { name, file, description });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Each skill file in `skillDirs` order, nearest first, unread: a name in more than one directory appears for each. */
function skillFiles(
  folder: string | undefined,
  home: string,
): Array<{ name: string; file: string }> {
  const files: Array<{ name: string; file: string }> = [];
  for (const dir of skillDirs(folder, home)) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      try {
        if (statSync(path).isDirectory()) {
          if (existsSync(join(path, 'SKILL.md')))
            files.push({ name: entry.name, file: join(path, 'SKILL.md') });
        } else if (entry.name.endsWith('.md')) {
          files.push({ name: entry.name.slice(0, -'.md'.length), file: path });
        }
      } catch {
        continue; // dangling symlink
      }
    }
  }
  return files;
}

/**
 * Codex only discovers its own skill roots (`.agents/skills`), never
 * `.claude/skills`, so a Codex turn gets the catalogue as text. Returns
 * undefined when there are no skills.
 */
export function skillCatalogueText(
  skills: readonly FoundSkill[],
  store: PromptStore = prompts,
): string | undefined {
  if (skills.length === 0) return undefined;
  const lines = skills.map((s) => {
    const d = s.description.length > 160 ? s.description.slice(0, 157) + '...' : s.description;
    return `- ${s.name}: ${d} (${s.file})`;
  });
  return [store.text('agent.codex-skill-catalogue'), ...lines].join('\n');
}

/**
 * Fingerprint of the skills a chat in `folder` can see: name, file, size and mtime. Any add, remove, rename or edit
 * changes it, and no file is opened: this runs at every tool boundary of every live turn.
 */
function skillsFingerprint(folder: string | undefined, home: string): string {
  return skillFiles(folder, home)
    .map((s) => {
      const st = statSync(s.file);
      return `${s.name}\0${s.file}\0${st.size}\0${st.mtimeMs}`;
    })
    .join('\n');
}

/**
 * A check to run at each tool boundary of a live agent process: when the skills
 * on disk differ from the last time it looked, calls `reload` so the process
 * picks them up mid-turn rather than on the next one. A failed reload throws
 * and is retried on the next check.
 */
export function skillsReloader(
  folder: string | undefined,
  reload: () => Promise<unknown>,
  home = process.env['HOME'] ?? homedir(),
): () => Promise<void> {
  let seen = skillsFingerprint(folder, home);
  return async () => {
    const now = skillsFingerprint(folder, home);
    if (now === seen) return;
    await reload();
    seen = now;
  };
}
