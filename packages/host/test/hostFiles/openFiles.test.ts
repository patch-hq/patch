// The watch on open files (spec/02 § Open files).

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { contentVersion } from '../../src/hostFiles/errors.js';
import { OpenFiles } from '../../src/hostFiles/openFiles.js';

let dir: string;
let file: string;
let open: OpenFiles;
let sent: { path: string; version?: string }[];

const send = (event: WireEvent): void => {
  if (event.type !== 'patch.host_file_changed') throw new Error(`unexpected ${event.type}`);
  sent.push({ path: event.path, ...(event.version ? { version: event.version } : {}) });
};
const says = (path: string, content: string) =>
  vi.waitFor(() => expect(sent).toContainEqual({ path, version: contentVersion(content) }), 3000);
const settle = () => new Promise((r) => setTimeout(r, 80));

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-open-files-')));
  file = join(dir, 'a.md');
  writeFileSync(file, 'one');
  sent = [];
  open = new OpenFiles('h1', 10);
});
afterEach(() => {
  open.clear();
  rmSync(dir, { recursive: true, force: true });
});

describe('OpenFiles', () => {
  it('announces a file as it starts watching it, and once only while it stays open', async () => {
    open.set([file], send);
    await says(file, 'one');
    open.set([file], send);
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('announces a write, a replacement by rename and a delete', async () => {
    open.set([file], send);
    await says(file, 'one');
    writeFileSync(file, 'written');
    await says(file, 'written');
    writeFileSync(join(dir, 'tmp'), 'replaced');
    renameSync(join(dir, 'tmp'), file);
    await says(file, 'replaced');
    rmSync(file);
    await vi.waitFor(() => expect(sent).toContainEqual({ path: file }), 3000);
  });

  it('follows a file through a symlink and a folder that is removed and made again', async () => {
    const link = join(dir, 'link.md');
    symlinkSync(file, link);
    const nested = join(dir, 'sub', 'b.md');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(nested, 'nested');
    open.set([link, nested], send);
    await says(link, 'one');
    await says(nested, 'nested');
    writeFileSync(file, 'through the link');
    await says(link, 'through the link');
    rmSync(join(dir, 'sub'), { recursive: true });
    await vi.waitFor(() => expect(sent).toContainEqual({ path: nested }), 3000);
    mkdirSync(join(dir, 'sub'));
    writeFileSync(nested, 'back again');
    await says(nested, 'back again');
  });

  it('says nothing of a file that is no longer open, or after it is cleared', async () => {
    const other = join(dir, 'other.md');
    writeFileSync(other, 'other');
    open.set([file, other], send);
    await says(file, 'one');
    await says(other, 'other');
    open.set([other], send);
    writeFileSync(file, 'unseen');
    writeFileSync(other, 'seen');
    await says(other, 'seen');
    open.clear();
    writeFileSync(other, 'unseen');
    await settle();
    expect(sent).not.toContainEqual(expect.objectContaining({ version: contentVersion('unseen') }));
  });

  it('announces everything again to a link that came back', async () => {
    open.set([file], send);
    await says(file, 'one');
    open.clear();
    sent = [];
    open.set([file], send);
    await says(file, 'one');
  });

  it('ignores a path that is not absolute and normal', async () => {
    open.set(['a.md', `${dir}/../a.md`], send);
    await settle();
    expect(sent).toEqual([]);
  });
});
