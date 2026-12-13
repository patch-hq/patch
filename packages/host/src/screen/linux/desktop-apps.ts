// `open` on Linux: xdg-open for a path or address, gtk-launch for an app found by name.

import { access, readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { ScreenBlockedError, ScreenDriverError } from '../driver.js';
import { RunError, type Run } from './types.js';

interface DesktopEntry {
  /** The id gtk-launch takes: the file name under applications/, `/` as `-`, without `.desktop`. */
  id: string;
  name: string;
}

export function dataDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? homedir();
  const dataHome = env.XDG_DATA_HOME || join(home, '.local/share');
  const dirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
  return [
    dataHome,
    ...dirs,
    join(home, '.local/share/flatpak/exports/share'),
    '/var/lib/flatpak/exports/share',
    '/var/lib/snapd/desktop',
  ].filter((d, i, all) => all.indexOf(d) === i);
}

/** `Name=` of the `[Desktop Entry]` group; undefined for hidden entries and non-applications. */
export function parseDesktopFile(text: string): string | undefined {
  let inEntry = false;
  let name: string | undefined;
  let hidden = false;
  let isApp = true;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inEntry = line === '[Desktop Entry]';
      continue;
    }
    if (!inEntry || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key === 'Name') name = val;
    else if (key === 'NoDisplay' || key === 'Hidden') hidden ||= val === 'true';
    else if (key === 'Type') isApp = val === 'Application';
  }
  return hidden || !isApp ? undefined : name;
}

async function walk(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.name.endsWith('.desktop')) out.push(p);
  }
}

export async function listApps(env: NodeJS.ProcessEnv): Promise<DesktopEntry[]> {
  const found = new Map<string, DesktopEntry>();
  for (const base of dataDirs(env)) {
    const root = join(base, 'applications');
    const files: string[] = [];
    await walk(root, files);
    for (const f of files) {
      const id = relative(root, f)
        .replace(/\.desktop$/, '')
        .replace(/\//g, '-');
      if (found.has(id)) continue; // earlier directories win, as the spec says
      const name = parseDesktopFile(await readFile(f, 'utf8'));
      if (name) found.set(id, { id, name });
    }
  }
  return [...found.values()];
}

export async function findApp(apps: DesktopEntry[], want: string): Promise<DesktopEntry> {
  const w = want.trim().toLowerCase();
  const exact = apps.filter((a) => a.name.toLowerCase() === w || a.id.toLowerCase() === w);
  if (exact.length >= 1) return exact[0] as DesktopEntry;
  const partial = apps.filter(
    (a) => a.name.toLowerCase().includes(w) || a.id.toLowerCase().includes(w),
  );
  if (partial.length === 1) return partial[0] as DesktopEntry;
  if (partial.length > 1) {
    throw new ScreenDriverError(
      `"${want}" matches more than one app: ${partial.map((a) => a.name).join(', ')}; use the full name`,
    );
  }
  throw new ScreenDriverError(
    `no installed app is named "${want}" (looked for a .desktop file with that Name in the XDG data directories)`,
  );
}

export async function openTarget(
  run: Run,
  env: NodeJS.ProcessEnv,
  target: { app?: string; path?: string; url?: string },
): Promise<void> {
  if (target.app !== undefined) {
    const app = await findApp(await listApps(env), target.app);
    await launch(run, 'gtk-launch', [app.id], 'gtk-launch (package)');
    return;
  }
  if (target.path !== undefined) {
    try {
      await access(target.path);
    } catch {
      throw new ScreenDriverError(`${target.path} does not exist`);
    }
    await launch(run, 'xdg-open', [target.path], 'xdg-utils (package)');
    return;
  }
  if (target.url !== undefined) {
    try {
      new URL(target.url);
    } catch {
      throw new ScreenDriverError(
        `"${target.url}" is not an address (it needs a scheme, such as https://)`,
      );
    }
    await launch(run, 'xdg-open', [target.url], 'xdg-utils (package)');
    return;
  }
  throw new ScreenDriverError('nothing to open: give an app, a path or a url');
}

async function launch(run: Run, cmd: string, args: string[], pkg: string): Promise<void> {
  try {
    // xdg-open can stay up for as long as the program it started: after 10 s it counts as started.
    await run(cmd, args, { timeoutMs: 10_000, okOnTimeout: true });
  } catch (err) {
    if (err instanceof RunError) {
      if (err.missing)
        throw new ScreenBlockedError({ permission: 'package', label: pkg, canOpenSettings: false });
      throw new ScreenDriverError(err.message);
    }
    throw err;
  }
}
