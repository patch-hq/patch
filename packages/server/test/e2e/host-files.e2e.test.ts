// The Files service end to end: a surface's REST call crosses the real server,
// the real host link and the real host handler, and acts on a real folder.

import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { record, startHarness, until, type E2EHarness } from './harness.js';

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

  it('tells every surface when an open file is changed by something other than Patch', async () => {
    const { call, q, folder } = await boot();
    const path = join(folder, 'open.md');
    writeFileSync(path, 'one');
    const editor = await h!.connectSurface('editor');
    const other = await h!.connectSurface('other');
    const heard = record(editor, ['patch.host_file_changed']);
    const heardByOther = record(other, ['patch.host_file_changed']);
    const versions = (events: WireEvent[]) =>
      events.map((e) => (e.type === 'patch.host_file_changed' ? e.version : undefined));
    const diskVersion = async () =>
      (await call('GET', `/files/content${q(path)}`)).json().version as string;
    const told = async (label: string) => {
      const version = await diskVersion();
      await until(
        () => versions(heard).includes(version) && versions(heardByOther).includes(version),
        5000,
        label,
      );
    };

    editor.send({ type: 'patch.host_files.open', hostId: h!.hostId, paths: [path] });
    await told('announced on opening');
    writeFileSync(path, 'two');
    await told('a write');
    writeFileSync(`${path}.tmp`, 'three');
    renameSync(`${path}.tmp`, path);
    await told('a replacement');

    await h!.restartHost();
    writeFileSync(path, 'four');
    await told('a change after the host restarted');

    editor.close();
    await until(() => [...h!.built.connections.allConns()].length === 1, 5000, 'editor gone');
    await new Promise((r) => setTimeout(r, 200));
    const before = heardByOther.length;
    writeFileSync(path, 'five');
    await new Promise((r) => setTimeout(r, 1200));
    expect(heardByOther).toHaveLength(before);
  }, 30_000);
});
