import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { HostFilePlace } from '@patch/wire';

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

/** The project folders offered as places; the rest are reached by search. */
export const MAX_PROJECT_PLACES = 20;

/** Where a surface can start on this host: skills, Claude settings, the project folders (most recently used first), Home and the whole disk. */
export async function places(home: string, projects: readonly string[]): Promise<HostFilePlace[]> {
  const candidates: HostFilePlace[] = [
    { kind: 'skills', label: 'Skills', path: join(home, '.claude', 'skills') },
    { kind: 'claude', label: 'Claude settings', path: join(home, '.claude') },
    ...projects
      .filter((path) => path !== home && path !== '/')
      .slice(0, MAX_PROJECT_PLACES)
      .map((path) => ({ kind: 'project' as const, label: basename(path), path })),
    { kind: 'home', label: 'Home', path: home },
    { kind: 'root', label: 'Whole disk', path: '/' },
  ];
  const present = await Promise.all(candidates.map((p) => isDirectory(p.path)));
  return candidates.filter((_, i) => present[i]);
}
