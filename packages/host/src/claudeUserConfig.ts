// The user's own Claude config, as a chat's process is given it: an ordinary one by links, a restricted one
// by a copy (spec/08 § Outside content).

import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk';

/** `~/.claude` unless `CLAUDE_CONFIG_DIR` says otherwise. */
export const realClaudeConfigDir = (): string =>
  process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');

/** What a chat needs from the user's own Claude config dir. */
const USER_CONFIG_ENTRIES = [
  'skills',
  'agents',
  'commands',
  'plugins',
  'settings.json',
  'CLAUDE.md',
];
const CREDENTIALS = '.credentials.json';

/**
 * Each chat runs under its own `CLAUDE_CONFIG_DIR`
 * (`~/.patch/chats/<id>/claude`), holding only its transcript — so none of the
 * user's own skills, agents, commands or settings would load. Link them in
 * from the real config dir, and the credentials file if there is one. A no-op
 * when the config dir is the real one. Throws on a failed link: a chat
 * silently missing its skills is the bug this exists to prevent.
 */
export function linkUserConfigIntoChatDir(
  env: SpawnOptions['env'],
  realDir: string = realClaudeConfigDir(),
): void {
  const dir = env['CLAUDE_CONFIG_DIR'];
  if (dir === undefined || dir === realDir) return;
  mkdirSync(dir, { recursive: true });
  for (const name of [...USER_CONFIG_ENTRIES, CREDENTIALS]) {
    const src = join(realDir, name);
    const dest = join(dir, name);
    if (!existsSync(src)) continue;
    try {
      lstatSync(dest);
      continue; // already there
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    symlinkSync(src, dest);
  }
}

/** What plugins are installed from, not what is installed. */
const NOT_INSTALLED = /^(marketplaces|plugin-directory-cache.*)$/;

/**
 * Copies the user's config into `dir`, where nothing written to it reaches the user's own. The sign-in is
 * left out: the process is handed the account's.
 */
export async function copyUserConfigInto(
  dir: string,
  realDir: string = realClaudeConfigDir(),
): Promise<void> {
  const plugins = existsSync(join(realDir, 'plugins'))
    ? await readdir(join(realDir, 'plugins'))
    : [];
  const names = [
    ...USER_CONFIG_ENTRIES.filter((name) => name !== 'plugins'),
    ...plugins.filter((name) => !NOT_INSTALLED.test(name)).map((name) => join('plugins', name)),
  ].filter((name) => existsSync(join(realDir, name)));
  await Promise.all(names.map((name) => copyApart(join(realDir, name), join(dir, name))));
  await installedInto(join(dir, 'plugins'), join(realDir, 'plugins'));
  await marketplacesInto(join(dir, 'plugins'));
}

/**
 * Copies `src`, sharing its blocks where the disk can. A link that stays inside it is kept; what any other
 * leads to is copied in its place, unless it leads back to what is being copied (`within`).
 */
async function copyApart(src: string, dest: string, within: string[] = []): Promise<void> {
  const root = realpathSync(src);
  if (within.includes(root)) return;
  const outside: string[] = [];
  await cp(root, dest, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (at) => {
      const stat = lstatSync(at);
      if (!stat.isSymbolicLink()) return stat.isFile() || stat.isDirectory();
      if (!existsSync(at)) return false;
      if (!isAbsolute(readlinkSync(at)) && realpathSync(at).startsWith(root + sep)) return true;
      outside.push(at);
      return false;
    },
  });
  for (const at of outside) await copyApart(at, join(dest, relative(root, at)), [...within, root]);
}

interface Installed {
  plugins?: Record<string, { installPath?: string }[]>;
}

/** Claude Code notes where each plugin is by its full path, so a copy of the note would still lead to the user's own. */
async function installedInto(dir: string, realDir: string): Promise<void> {
  const file = join(dir, 'installed_plugins.json');
  if (!existsSync(file)) return;
  const noted = JSON.parse(await readFile(file, 'utf8')) as Installed;
  const from = realpathSync(realDir) + sep;
  const plugins: Installed['plugins'] = {};
  for (const [plugin, installs] of Object.entries(noted.plugins ?? {})) {
    const there = installs.filter((i) => i.installPath === undefined || existsSync(i.installPath));
    for (const install of there) {
      if (install.installPath === undefined) continue;
      const at = realpathSync(install.installPath);
      if (at.startsWith(from)) install.installPath = join(dir, at.slice(from.length));
    }
    if (there.length > 0) plugins[plugin] = there;
  }
  await writeFile(file, JSON.stringify({ ...noted, plugins }, null, 2));
}

interface Marketplace {
  source: { source: string; path?: string };
  installLocation: string;
}

/** Claude Code loads no plugin whose marketplace's listing it cannot read. */
async function marketplacesInto(dir: string): Promise<void> {
  const file = join(dir, 'known_marketplaces.json');
  if (!existsSync(file)) return;
  const noted = JSON.parse(await readFile(file, 'utf8')) as Record<string, Marketplace>;
  const copied: Record<string, Marketplace> = {};
  for (const [name, market] of Object.entries(noted)) {
    const to = join(dir, 'marketplaces', name);
    await orSay(`marketplace ${name}`, async () => {
      await marketplaceInto(to, market);
      const { source, installLocation } = market;
      const path = source.path && join(to, relative(installLocation, source.path));
      copied[name] = { ...market, source: { ...source, path }, installLocation: to };
    });
  }
  await writeFile(file, JSON.stringify(copied, null, 2));
  await declaredAs(copied, join(dir, '..', 'settings.json'));
}

/** Claude Code puts back the source the settings give where the note has another. */
async function declaredAs(copied: Record<string, Marketplace>, file: string): Promise<void> {
  if (!existsSync(file)) return;
  const settings = JSON.parse(await readFile(file, 'utf8')) as {
    extraKnownMarketplaces?: Record<string, Pick<Marketplace, 'source'>>;
  };
  const declared = Object.entries(settings.extraKnownMarketplaces ?? {});
  const local = declared.filter(([name]) => copied[name]?.source.path !== undefined);
  if (local.length === 0) return;
  for (const [name, entry] of local) entry.source = copied[name]!.source;
  await writeFile(file, JSON.stringify(settings, null, 2));
}

interface Listing {
  metadata?: { pluginRoot?: string };
  plugins?: { name: string; source: unknown }[];
}

async function marketplaceInto(to: string, market: Marketplace): Promise<void> {
  const from = realpathSync(market.installLocation);
  // One added by its web address is noted as the listing's own file.
  const at = lstatSync(from).isFile() ? '' : join('.claude-plugin', 'marketplace.json');
  const text = await readFile(join(from, at), 'utf8');
  const listing = JSON.parse(text) as Listing;
  await mkdir(dirname(join(to, at)), { recursive: true });
  await writeFile(join(to, at), text);
  // Claude Code loads the plugins of a local folder from there, not from what it installed of them.
  if (!['directory', 'file'].includes(market.source.source)) return;
  for (const { name, source } of listing.plugins ?? []) {
    if (typeof source !== 'string') continue;
    await orSay(`plugin ${name}`, async () => {
      const root = source.startsWith('./') ? '' : (listing.metadata?.pluginRoot ?? '');
      const plugin = relative(from, resolve(from, root, source));
      if (plugin.startsWith('..')) throw new Error(`${source} is outside its marketplace`);
      await copyApart(join(from, plugin), join(to, plugin));
    });
  }
}

/** What cannot be copied is missing for the run, and the rest is not. */
async function orSay(what: string, copy: () => Promise<void>): Promise<void> {
  try {
    await copy();
  } catch (e) {
    console.error(`[claude] a restricted process starts without the ${what}: ${String(e)}`);
  }
}
