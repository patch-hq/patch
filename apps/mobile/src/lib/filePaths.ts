// How the Files screens write and split paths (spec/15 § Files). Paths are absolute; `/` is the root.

import { parentOf } from '@patch/client';

export interface Crumb {
  label: string;
  path: string;
}

/** The path from `/`, each segment tappable; the home folder is one segment, `~`. */
export function crumbs(path: string, home: string | null): Crumb[] {
  const out: Crumb[] = [{ label: '/', path: '/' }];
  let base = '/';
  let rest = path;
  if (home && home !== '/' && (path === home || path.startsWith(`${home}/`))) {
    out.push({ label: '~', path: home });
    base = home;
    rest = path.slice(home.length);
  }
  let at = base === '/' ? '' : base;
  for (const name of rest.split('/').filter(Boolean)) {
    at = `${at}/${name}`;
    out.push({ label: name, path: at });
  }
  return out;
}

/** `path` with the home folder written `~`. */
export function tilde(path: string, home: string | null): string {
  if (!home || home === '/') return path;
  if (path === home) return '~';
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || '/';

/** The folder holding `path`, as shown under a file's name. */
export const folderOf = (path: string, home: string | null): string => tilde(parentOf(path), home);

export const childPath = (dir: string, name: string): string =>
  dir === '/' ? `/${name}` : `${dir}/${name}`;

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
export const isImagePath = (path: string): boolean => IMAGE.test(path);

/** A byte count as a person reads it: `812 B`, `4.2 KB`, `1.3 MB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = (bytes / 1024).toFixed(1);
  if (bytes < 1024 * 1024 && kb !== '1024.0') return `${kb} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
