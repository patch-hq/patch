// Claude Code with a folder's project settings off reads neither its CLAUDE.md files nor its
// skills. This puts those back without what they can run or allow by themselves.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** Frontmatter that describes a skill. `hooks` and `allowed-tools` are not among it. */
const DESCRIBING_KEYS = [
  'name',
  'description',
  'argument-hint',
  'arguments',
  'disable-model-invocation',
  'user-invocable',
];

/** The plugin's name, so its skills are listed as `repo:<name>`; `/<name>` still finds them. */
export const REPO_PLUGIN = 'repo';

/**
 * The describing keys of a frontmatter block, each value written again as one quoted string, so no
 * structure the file declared survives.
 */
function describing(block: string): string[] {
  const values = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of block.split(/\r\n|\r|\n/)) {
    if (/^[ \t]/.test(line)) {
      current?.push(line.trim());
      continue;
    }
    const key = /^([a-z-]+):[ \t]*(.*)$/.exec(line);
    current = undefined;
    if (!key || !DESCRIBING_KEYS.includes(key[1]!)) continue;
    current = [/^[|>][+-]?$/.test(key[2]!) ? '' : key[2]!.trim()];
    values.set(key[1]!, current);
  }
  return [...values].map(([key, parts]) => {
    const text = parts.join(' ').trim();
    const bare = /^(["'])(.*)\1$/.exec(text)?.[2] ?? text;
    return `${key}: ${/^(true|false)$/.test(bare) ? bare : JSON.stringify(bare)}`;
  });
}

/**
 * A skill or command file with only its describing frontmatter and no inline shell, named `name`:
 * a plugin's skill answers to a bare `/name` only when its frontmatter says it.
 */
export function inert(text: string, name: string): string {
  const source = text.replace(/^\uFEFF/, '');
  const match = /^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  const body = (match ? source.slice(match[0].length) : source)
    .replace(/!`/g, '`')
    .replace(/^([ \t]*)```!/gm, '$1```');
  // Always written, so a `---` further down is body and never read as frontmatter.
  const declared = match ? describing(match[1]!).filter((line) => !line.startsWith('name:')) : [];
  return ['---', `name: ${JSON.stringify(name)}`, ...declared, '---', body].join('\n');
}

/** The folder and those above it, nearest first. */
function ancestors(folder: string): string[] {
  const out = [resolve(folder)];
  while (dirname(out.at(-1)!) !== out.at(-1)) out.push(dirname(out.at(-1)!));
  return out;
}

/** Where Claude Code looks for a project's skills: the folder up to its repository's root. */
function projectDirs(folder: string): string[] {
  const all = ancestors(folder);
  const root = all.findIndex((dir) => existsSync(join(dir, '.git')));
  return all
    .slice(0, root === -1 ? 1 : root + 1)
    .filter((dir) => dir !== homedir())
    .map((dir) => join(dir, '.claude'));
}

/** A command is carried as a skill: only a skill of a plugin answers to its bare `/name`. */
function copyCommands(from: string, to: string, prefix = ''): void {
  if (!existsSync(from)) return;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    if (entry.isDirectory()) copyCommands(source, to, `${prefix}${entry.name}-`);
    else if (entry.name.endsWith('.md')) {
      const name = `${prefix}${entry.name.slice(0, -'.md'.length)}`;
      const skill = join(to, name);
      if (existsSync(skill)) continue;
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), inert(readFileSync(source, 'utf8'), name));
    }
  }
}

function copySkills(from: string, to: string): void {
  if (!existsSync(from)) return;
  for (const name of readdirSync(from)) {
    const skill = join(from, name);
    // The nearest folder's skill of a name wins.
    if (!existsSync(join(skill, 'SKILL.md')) || existsSync(join(to, name))) continue;
    mkdirSync(join(to, name), { recursive: true });
    for (const file of readdirSync(skill)) {
      if (file.toLowerCase() === 'skill.md') continue;
      symlinkSync(join(skill, file), join(to, name, file));
    }
    writeFileSync(
      join(to, name, 'SKILL.md'),
      inert(readFileSync(join(skill, 'SKILL.md'), 'utf8'), name),
    );
  }
}

/** Build, at `pluginDir`, a plugin holding the folder's skills and commands and nothing else. */
export function writeRepoPlugin(folder: string, pluginDir: string): void {
  rmSync(pluginDir, { recursive: true, force: true });
  mkdirSync(join(pluginDir, '.claude-plugin'), { recursive: true });
  writeFileSync(
    join(pluginDir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: REPO_PLUGIN }),
  );
  const skills = join(pluginDir, 'skills');
  const dirs = projectDirs(folder);
  // Skills first: one wins over a command of its name.
  for (const dir of dirs) copySkills(join(dir, 'skills'), skills);
  for (const dir of dirs) copyCommands(join(dir, 'commands'), skills);
}

/**
 * The CLAUDE.md files above the folder, outermost first, for the system prompt: Claude Code is given
 * the folder itself and reads its own. Their `@` imports are not followed.
 */
export function instructionsAbove(folder: string): string | undefined {
  const found = ancestors(folder)
    .slice(1)
    .reverse()
    .flatMap((dir) =>
      ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'].map((name) => join(dir, name)),
    )
    // The user's own is read as their setting.
    .filter((path) => path !== join(homedir(), '.claude', 'CLAUDE.md') && existsSync(path))
    .map((path) => `Contents of ${path}:\n\n${readFileSync(path, 'utf8')}`);
  return found.length > 0 ? found.join('\n\n') : undefined;
}

/** What a run without the folder's own settings is given back from it: nothing unless it is trusted. */
export function carryFromFolder(
  folder: string,
  pluginDir: string,
  trusted: boolean,
): { repoPlugin: string; above: string | undefined } | undefined {
  if (!trusted) return undefined;
  writeRepoPlugin(folder, pluginDir);
  return { repoPlugin: pluginDir, above: instructionsAbove(folder) };
}
