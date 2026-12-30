import type { Page, Route } from '@playwright/test';

export const HOME = '/home/tom';
export const PROJECT = '/home/tom/projects/portfolio';

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export interface FakeHost {
  /** What is on disk: absolute path to text. */
  files: Map<string, string>;
  /** Every save the host accepted, in order. */
  writes: { path: string; content: string }[];
  /** Change a file behind the editor's back; the next read or save sees it. */
  touch(path: string, content: string): string;
  versionOf(path: string): string;
  /** While true every save fails, as a host with a full disk would. */
  refuseSaves: boolean;
}

/** A fake host file service for the dev harness: the routes under `/api/hosts/d1/files`. */
export async function fakeHost(page: Page, seed: Record<string, string>): Promise<FakeHost> {
  const files = new Map(Object.entries(seed));
  const versions = new Map<string, number>([...files.keys()].map((p) => [p, 1]));
  const writes: FakeHost['writes'] = [];
  const state = { refuseSaves: false };
  const version = (p: string): string => `v${versions.get(p) ?? 0}`;

  const children = (dir: string): { name: string; type: 'file' | 'dir'; size?: number }[] => {
    const prefix = dir === '/' ? '/' : `${dir}/`;
    const seen = new Map<string, { name: string; type: 'file' | 'dir'; size?: number }>();
    for (const [p, text] of files) {
      if (!p.startsWith(prefix) || p === dir) continue;
      const [name, ...rest] = p.slice(prefix.length).split('/');
      if (!name) continue;
      if (rest.length > 0) seen.set(name, { name, type: 'dir' });
      else seen.set(name, { name, type: 'file', size: text.length });
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  const isDir = (p: string): boolean => p === '/' || children(p).length > 0;
  const json = (route: Route, body: unknown, status = 200): Promise<void> =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route('**/api/hosts/d1/files**', async (route) => {
    const url = new URL(route.request().url());
    const op = url.pathname.replace(/^.*\/files\/?/, '');
    const path = url.searchParams.get('path') ?? HOME;
    const method = route.request().method();
    if (op === '' && method === 'GET') {
      if (!isDir(path)) return json(route, { error: 'not_a_directory', message: path }, 400);
      const parent = path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/';
      return json(route, { path, parent, entries: children(path) });
    }
    if (op === 'places') {
      return json(route, { home: HOME, places: [{ kind: 'home', label: 'Home', path: HOME }] });
    }
    if (op === 'recent') return json(route, { changes: [] });
    if (op === 'status') return json(route, { path, repo: false });
    if (op === 'head') return json(route, { path, hasBaseline: false });
    if (op === 'raw') return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    if (op === 'content' && method === 'GET') {
      const text = files.get(path);
      if (text === undefined) return json(route, { error: 'not_found', message: path }, 404);
      return json(route, { path, content: text, size: text.length, version: version(path) });
    }
    if (op === 'create') {
      const { path: made } = route.request().postDataJSON() as { path: string };
      if (files.has(made))
        return json(route, { error: 'exists', message: `already exists: ${made}` }, 409);
      files.set(made, '');
      versions.set(made, 1);
      return json(route, { path: made });
    }
    if (op === 'delete') {
      const { path: gone } = route.request().postDataJSON() as { path: string };
      files.delete(gone);
      return json(route, { path: gone });
    }
    if (op === 'rename') {
      const { path: from, to } = route.request().postDataJSON() as { path: string; to: string };
      for (const [p, text] of [...files]) {
        if (p !== from && !p.startsWith(`${from}/`)) continue;
        const next = to + p.slice(from.length);
        files.delete(p);
        files.set(next, text);
        versions.set(next, versions.get(p) ?? 1);
      }
      return json(route, { path: to });
    }
    if (op === 'content' && method === 'PUT' && state.refuseSaves) {
      return json(route, { error: 'internal', message: 'disk full' }, 500);
    }
    if (op === 'content' && method === 'PUT') {
      const body = route.request().postDataJSON() as {
        path: string;
        content: string;
        baseVersion: string;
      };
      if (body.baseVersion !== version(body.path)) {
        return json(route, { error: 'conflict', message: 'changed on disk' }, 409);
      }
      files.set(body.path, body.content);
      versions.set(body.path, (versions.get(body.path) ?? 0) + 1);
      writes.push({ path: body.path, content: body.content });
      return json(route, {
        path: body.path,
        size: body.content.length,
        version: version(body.path),
      });
    }
    return json(route, { error: 'not_found', message: op }, 404);
  });

  return Object.assign(state, {
    files,
    writes,
    versionOf: version,
    touch(path, content) {
      files.set(path, content);
      versions.set(path, (versions.get(path) ?? 0) + 1);
      return version(path);
    },
  });
}
