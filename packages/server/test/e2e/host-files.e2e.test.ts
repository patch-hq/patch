// The Files service end to end: a surface's REST call crosses the real server,
// the real host link and the real host handler, and acts on a real folder.

import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startHarness, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

async function boot() {
  h = await startHarness();
  const jwt = await h.mintSurface('files-surface');
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h!.built.app.inject({
      method,
      url: `/api/hosts/${h!.hostId}${url}`,
      headers: { authorization: `Bearer ${jwt}` },
      ...(payload ? { payload } : {}),
    });
  const q = (p: string) => `?path=${encodeURIComponent(p)}`;
  return { call, q, folder: h.folder };
}

describe('e2e host files', () => {
  it('reads a file and lists its folder by absolute path', async () => {
    const { call, q, folder } = await boot();
    mkdirSync(join(folder, 'src'));
    writeFileSync(join(folder, 'src', 'a.ts'), 'export const a = 1;\n');
    const read = await call('GET', `/files/content${q(join(folder, 'src', 'a.ts'))}`);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ content: 'export const a = 1;\n' });
    const list = await call('GET', `/files${q(folder)}`);
    expect(list.json().entries).toEqual([expect.objectContaining({ name: 'src', type: 'dir' })]);
  });

  it('saves against the version it was opened at and refuses a stale one', async () => {
    const { call, q, folder } = await boot();
    const path = join(folder, 'note.md');
    writeFileSync(path, 'one');
    const { version } = (await call('GET', `/files/content${q(path)}`)).json();
    const saved = await call('PUT', '/files/content', {
      path,
      content: 'two',
      baseVersion: version,
    });
    expect(saved.statusCode).toBe(200);
    expect(readFileSync(path, 'utf8')).toBe('two');
    const stale = await call('PUT', '/files/content', {
      path,
      content: 'three',
      baseVersion: version,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'conflict' });
    expect(readFileSync(path, 'utf8')).toBe('two');
  });

  it('creates, renames and deletes, never overwriting or recursing', async () => {
    const { call, folder } = await boot();
    const a = join(folder, 'a.md');
    const b = join(folder, 'b.md');
    const dir = join(folder, 'dir');
    expect((await call('POST', '/files/create', { path: a })).statusCode).toBe(200);
    expect((await call('POST', '/files/create', { path: a })).json()).toMatchObject({
      error: 'exists',
    });
    expect((await call('POST', '/files/mkdir', { path: dir })).statusCode).toBe(200);
    writeFileSync(join(dir, 'inner.md'), 'x');
    expect((await call('POST', '/files/delete', { path: dir })).json()).toMatchObject({
      error: 'not_empty',
    });
    expect((await call('POST', '/files/rename', { path: a, to: b })).statusCode).toBe(200);
    expect(existsSync(a)).toBe(false);
    expect(existsSync(b)).toBe(true);
    expect(
      (await call('POST', '/files/rename', { path: b, to: join(dir, 'inner.md') })).json(),
    ).toMatchObject({ error: 'exists' });
    expect((await call('POST', '/files/delete', { path: b })).statusCode).toBe(200);
    expect(existsSync(b)).toBe(false);
  });

  it('offers places and an empty recent list', async () => {
    const { call } = await boot();
    const places = (await call('GET', '/files/places')).json();
    expect(places.home).toEqual(expect.any(String));
    expect(places.places.length).toBeGreaterThan(0);
    expect((await call('GET', '/files/recent')).json()).toEqual({ changes: [] });
  });

  it('refuses a relative path', async () => {
    const { call, q } = await boot();
    const res = await call('GET', `/files/content${q('relative/a.md')}`);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'path_invalid' });
  });
});
