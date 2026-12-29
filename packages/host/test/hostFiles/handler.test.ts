// The host file service (spec/02 § Files, spec/03 § Files).
//
// Real files in a temp dir — the handler's whole job is what lands on disk, so
// the filesystem is real; `rename` only passes through, so one test can make it
// report a move across filesystems, which a temp dir cannot produce.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readlinkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { PatchHostFilesRequestEvent, WireEvent } from '@patch/wire';
import {
  HOST_FILE_MAX_BYTES,
  contentVersion,
  isCanonicalAbsolute,
  isUtf8Text,
} from '../../src/hostFiles/errors.js';
import { handleHostFilesRequest, type HostFilesDeps } from '../../src/hostFiles/handler.js';
import { MAX_PROJECT_PLACES } from '../../src/hostFiles/places.js';

/** What a test does to the disk in the middle of an operation: `act`, once `calls` calls of `name` have answered. */
const midway = vi.hoisted(() => ({
  name: '',
  calls: 0,
  act: (): void => undefined,
  answered(name: string): void {
    if (this.name === name && --this.calls === 0) this.act();
  },
}));

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  const watched =
    <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const answer = await call(...args);
      midway.answered(name);
      return answer;
    };
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    realpath: watched('realpath', actual.realpath),
    open: watched('open', actual.open),
  };
});

vi.mock('../../src/openedFile.js', async (original) => {
  const actual = await original<typeof import('../../src/openedFile.js')>();
  return {
    ...actual,
    isOpenAt: (fd: number, realPath: string) => {
      const answer = actual.isOpenAt(fd, realPath);
      midway.answered('isOpenAt');
      return answer;
    },
  };
});

type Response = Extract<WireEvent, { type: 'patch.host_files.response' }>;

const logger = pino({ level: 'silent' });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-hostfiles-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const noop: HostFilesDeps = {
  patchHome: '/nowhere/.patch',
  projects: () => [],
  recentChanges: () => [],
  changed: () => {},
  saved: () => {},
};

async function ask(
  req: Omit<PatchHostFilesRequestEvent, 'type' | 'requestId' | 'hostId'>,
  opts: Partial<HostFilesDeps> = {},
): Promise<Response> {
  const sent: WireEvent[] = [];
  await handleHostFilesRequest(
    { type: 'patch.host_files.request', requestId: 'r1', hostId: 'd1', ...req },
    (e) => sent.push(e),
    logger,
    'd1',
    { ...noop, ...opts },
  );
  expect(sent).toHaveLength(1);
  const res = sent[0] as Response;
  expect(res).toMatchObject({ type: 'patch.host_files.response', requestId: 'r1', hostId: 'd1' });
  return res;
}

describe('isCanonicalAbsolute', () => {
  it('accepts only absolute, already-normal paths', () => {
    expect(isCanonicalAbsolute('/')).toBe(true);
    expect(isCanonicalAbsolute('/home/tom/.claude')).toBe(true);
    for (const bad of ['rel/path', '', '/a/../b', '/a/./b', '/a//b', '/a/', '~/x']) {
      expect(isCanonicalAbsolute(bad), bad).toBe(false);
    }
  });
});

describe('isUtf8Text', () => {
  it('tells text from binary', () => {
    expect(isUtf8Text(Buffer.from('héllo ☃\n'))).toBe(true);
    expect(isUtf8Text(Buffer.from([0x68, 0x00, 0x69]))).toBe(false);
    expect(isUtf8Text(Buffer.from([0xff, 0xfe, 0x41]))).toBe(false);
  });
});

describe('list', () => {
  it('lists a folder of 10,000 files in one answer, sorted', async () => {
    for (let i = 0; i < 10_000; i++)
      writeFileSync(join(dir, `f${String(i).padStart(5, '0')}.txt`), 'x');
    const res = await ask({ op: 'list', path: dir });
    expect(res.entries).toHaveLength(10_000);
    expect(res.entries![0]!.name).toBe('f00000.txt');
    expect(res.entries![9_999]!.name).toBe('f09999.txt');
  }, 30_000);

  it('lists a directory, directories first then by name, with file sizes and the parent', async () => {
    mkdirSync(join(dir, 'skills'));
    writeFileSync(join(dir, 'b.md'), 'bb');
    writeFileSync(join(dir, '.hidden'), 'x');
    mkdirSync(join(dir, 'a-dir'));
    const res = await ask({ op: 'list', path: dir });
    expect(res.ok).toBe(true);
    expect(res.path).toBe(dir);
    expect(res.parent).toBe(join(dir, '..').replace(/\/$/, ''));
    expect(res.entries).toEqual([
      { name: 'a-dir', type: 'dir' },
      { name: 'skills', type: 'dir' },
      { name: '.hidden', type: 'file', size: 1 },
      { name: 'b.md', type: 'file', size: 2 },
    ]);
  });

  it('lists a symlink as what it points at, and a dangling one as other', async () => {
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), join(dir, 'linked'));
    symlinkSync(join(dir, 'gone'), join(dir, 'dangling'));
    const res = await ask({ op: 'list', path: dir });
    expect(res.entries).toEqual([
      { name: 'linked', type: 'dir' },
      { name: 'real', type: 'dir' },
      { name: 'dangling', type: 'other' },
    ]);
  });

  it('with NO path lists the home directory and says where that is', async () => {
    writeFileSync(join(dir, 'profile'), 'x');
    const res = await ask({ op: 'list' }, { home: dir });
    expect(res.ok).toBe(true);
    expect(res.path).toBe(dir);
    expect(res.entries?.map((e) => e.name)).toEqual(['profile']);
  });

  it('the root has no parent', async () => {
    const res = await ask({ op: 'list', path: '/' });
    expect(res.ok).toBe(true);
    expect(res.parent).toBeNull();
  });

  it('refuses a file, a missing path, and a relative path — each with its own code', async () => {
    writeFileSync(join(dir, 'f.txt'), 'x');
    expect((await ask({ op: 'list', path: join(dir, 'f.txt') })).error?.code).toBe(
      'not_a_directory',
    );
    expect((await ask({ op: 'list', path: join(dir, 'nope') })).error?.code).toBe('not_found');
    expect((await ask({ op: 'list', path: 'relative/dir' })).error?.code).toBe('path_invalid');
    expect((await ask({ op: 'list', path: `${dir}/../x` })).error?.code).toBe('path_invalid');
  });
});

describe('read', () => {
  it('returns the content, its size and a version that is the hash of the bytes', async () => {
    writeFileSync(join(dir, 'SKILL.md'), '# plant ☃\n');
    const res = await ask({ op: 'read', path: join(dir, 'SKILL.md') });
    expect(res).toMatchObject({
      ok: true,
      path: join(dir, 'SKILL.md'),
      content: '# plant ☃\n',
      size: Buffer.byteLength('# plant ☃\n'),
      version: contentVersion(Buffer.from('# plant ☃\n')),
    });
  });

  it('tails the end of a file past the size cap, from a line boundary', async () => {
    const lines = Array.from({ length: 200_000 }, (_, i) => `line ${i}`).join('\n') + '\n';
    writeFileSync(join(dir, 'daemon.log'), lines);
    const res = await ask({ op: 'tail', path: join(dir, 'daemon.log'), tailBytes: 100 });
    expect(res.ok).toBe(true);
    expect(res.content!.endsWith('line 199999\n')).toBe(true);
    expect(res.content!.startsWith('line ')).toBe(true);
    expect(res.content!.length).toBeLessThanOrEqual(100);
  });

  it('refuses a directory, a binary file, an oversized file and a missing path', async () => {
    mkdirSync(join(dir, 'd'));
    writeFileSync(join(dir, 'bin'), Buffer.from([1, 2, 0, 3]));
    writeFileSync(join(dir, 'big'), 'x'.repeat(HOST_FILE_MAX_BYTES + 1));
    expect((await ask({ op: 'read', path: join(dir, 'd') })).error?.code).toBe('not_a_file');
    expect((await ask({ op: 'read', path: join(dir, 'bin') })).error?.code).toBe('binary');
    expect((await ask({ op: 'read', path: join(dir, 'big') })).error?.code).toBe('too_large');
    expect((await ask({ op: 'read', path: join(dir, 'none') })).error?.code).toBe('not_found');
    expect((await ask({ op: 'read' })).error?.code).toBe('path_invalid');
  });

  it('sends the bytes of any file as base64, over the text cap, with the content version', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    writeFileSync(join(dir, 'pic.png'), bytes);
    const res = await ask({ op: 'raw', path: join(dir, 'pic.png') });
    expect(res).toMatchObject({
      ok: true,
      size: 6,
      version: contentVersion(bytes),
      dataBase64: bytes.toString('base64'),
    });
    expect((await ask({ op: 'raw', path: join(dir, 'none') })).error?.code).toBe('not_found');
  });

  it('says permission_denied when the host user cannot read it', async () => {
    if (process.getuid?.() === 0) return; // root reads everything
    writeFileSync(join(dir, 'secret'), 'x');
    chmodSync(join(dir, 'secret'), 0o000);
    expect((await ask({ op: 'read', path: join(dir, 'secret') })).error?.code).toBe(
      'permission_denied',
    );
  });
});

describe('read at scale', () => {
  it('reads a file at the 8 MiB cap', async () => {
    const text = 'x'.repeat(HOST_FILE_MAX_BYTES);
    writeFileSync(join(dir, 'big.txt'), text);
    const res = await ask({ op: 'read', path: join(dir, 'big.txt') });
    expect(res).toMatchObject({ ok: true, size: HOST_FILE_MAX_BYTES });
    expect(res.content).toHaveLength(HOST_FILE_MAX_BYTES);
  });
});

describe('write', () => {
  it('saves over the version it was opened at, keeps the mode, and reports the new version', async () => {
    const file = join(dir, 'run.sh');
    writeFileSync(file, 'echo old\n');
    chmodSync(file, 0o755);
    const changed = vi.fn();
    const saved = vi.fn();
    const res = await ask(
      {
        op: 'write',
        path: file,
        content: 'echo new\n',
        baseVersion: contentVersion('echo old\n'),
      },
      { changed, saved },
    );
    expect(res).toMatchObject({ ok: true, path: file, version: contentVersion('echo new\n') });
    expect(readFileSync(file, 'utf8')).toBe('echo new\n');
    expect(statSync(file).mode & 0o777).toBe(0o755);
    expect(changed).toHaveBeenCalledWith(file, contentVersion('echo new\n'));
    expect(saved).toHaveBeenCalledWith(file, 'echo old\n', 'echo new\n');
    // No temp file left behind.
    expect(readdirSync(dir)).toEqual(['run.sh']);
  });

  it('keeps group-write bits the umask would mask off a new temp file', async () => {
    const file = join(dir, 'shared.txt');
    writeFileSync(file, 'a');
    chmodSync(file, 0o664);
    const prior = process.umask(0o022);
    try {
      const res = await ask({
        op: 'write',
        path: file,
        content: 'b',
        baseVersion: contentVersion('a'),
      });
      expect(res.ok).toBe(true);
    } finally {
      process.umask(prior);
    }
    expect(statSync(file).mode & 0o777).toBe(0o664);
  });

  it('refuses a save whose base is no longer what is on disk, and writes nothing', async () => {
    const file = join(dir, 'SKILL.md');
    writeFileSync(file, 'v1');
    const opened = contentVersion('v1');
    writeFileSync(file, 'v2 from the agent');
    const changed = vi.fn();
    const res = await ask(
      { op: 'write', path: file, content: 'v1 edited', baseVersion: opened },
      { changed },
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('conflict');
    expect(res.error?.message).toContain('changed on disk since it was opened');
    expect(readFileSync(file, 'utf8')).toBe('v2 from the agent');
    expect(changed).not.toHaveBeenCalled();
  });

  it('writes THROUGH a symlink, leaving the link a link', async () => {
    const real = join(dir, 'real.md');
    writeFileSync(real, 'a');
    symlinkSync(real, join(dir, 'link.md'));
    const res = await ask({
      op: 'write',
      path: join(dir, 'link.md'),
      content: 'b',
      baseVersion: contentVersion('a'),
    });
    expect(res.ok).toBe(true);
    expect(readFileSync(real, 'utf8')).toBe('b');
    expect(readdirSync(dir).sort()).toEqual(['link.md', 'real.md']);
  });

  it('never creates a file: a missing target is not_found', async () => {
    const res = await ask({
      op: 'write',
      path: join(dir, 'new.md'),
      content: 'x',
      baseVersion: contentVersion(''),
    });
    expect(res.error?.code).toBe('not_found');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses a write missing content or base, and content over the cap', async () => {
    const file = join(dir, 'f');
    writeFileSync(file, 'x');
    expect((await ask({ op: 'write', path: file, content: 'y' })).error?.code).toBe('path_invalid');
    expect(
      (await ask({ op: 'write', path: file, baseVersion: contentVersion('x') })).error?.code,
    ).toBe('path_invalid');
    expect(
      (
        await ask({
          op: 'write',
          path: file,
          content: 'y'.repeat(HOST_FILE_MAX_BYTES + 1),
          baseVersion: contentVersion('x'),
        })
      ).error?.code,
    ).toBe('too_large');
    expect(readFileSync(file, 'utf8')).toBe('x');
  });

  it('a write the directory refuses is permission_denied, and leaves no temp file', async () => {
    if (process.getuid?.() === 0) return;
    const sub = join(dir, 'locked');
    mkdirSync(sub);
    const file = join(sub, 'f');
    writeFileSync(file, 'x');
    chmodSync(sub, 0o555);
    try {
      const res = await ask({
        op: 'write',
        path: file,
        content: 'y',
        baseVersion: contentVersion('x'),
      });
      expect(res.error?.code).toBe('permission_denied');
      expect(readdirSync(sub)).toEqual(['f']);
    } finally {
      chmodSync(sub, 0o755);
    }
  });
});

describe('create, mkdir, rename, delete', () => {
  it('creates an empty file and a directory, and announces each', async () => {
    const changed = vi.fn();
    expect((await ask({ op: 'create', path: join(dir, 'a.txt') }, { changed })).ok).toBe(true);
    expect((await ask({ op: 'mkdir', path: join(dir, 'sub') }, { changed })).ok).toBe(true);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('');
    expect(statSync(join(dir, 'sub')).isDirectory()).toBe(true);
    expect(changed.mock.calls).toEqual([[join(dir, 'a.txt')], [join(dir, 'sub')]]);
  });

  it('never overwrites and never makes a missing parent', async () => {
    writeFileSync(join(dir, 'a.txt'), 'keep');
    mkdirSync(join(dir, 'd'));
    expect((await ask({ op: 'create', path: join(dir, 'a.txt') })).error?.code).toBe('exists');
    expect((await ask({ op: 'mkdir', path: join(dir, 'd') })).error?.code).toBe('exists');
    expect((await ask({ op: 'create', path: join(dir, 'no', 'x.txt') })).error?.code).toBe(
      'not_found',
    );
    expect((await ask({ op: 'mkdir', path: join(dir, 'no', 'x') })).error?.code).toBe('not_found');
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('keep');
  });

  it('renames and moves a file or a directory, announcing both paths', async () => {
    writeFileSync(join(dir, 'a.txt'), 'a');
    mkdirSync(join(dir, 'd'));
    writeFileSync(join(dir, 'd', 'inner'), 'i');
    const changed = vi.fn();
    const moved = await ask(
      { op: 'rename', path: join(dir, 'a.txt'), to: join(dir, 'b.txt') },
      { changed },
    );
    expect(moved).toMatchObject({ ok: true, path: join(dir, 'b.txt') });
    expect((await ask({ op: 'rename', path: join(dir, 'd'), to: join(dir, 'e') })).ok).toBe(true);
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('a');
    expect(readFileSync(join(dir, 'e', 'inner'), 'utf8')).toBe('i');
    expect(changed.mock.calls).toEqual([[join(dir, 'a.txt')], [join(dir, 'b.txt')]]);
  });

  it('names a move across filesystems as one, not a raw errno', async () => {
    writeFileSync(join(dir, 'a.txt'), 'a');
    vi.mocked(rename).mockRejectedValueOnce(
      Object.assign(new Error('cross-device'), { code: 'EXDEV' }),
    );
    const res = await ask({ op: 'rename', path: join(dir, 'a.txt'), to: join(dir, 'b.txt') });
    expect(res.error).toMatchObject({
      code: 'internal',
      message: expect.stringContaining('across filesystems'),
    });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('a');
  });

  it('moves a link itself: to a directory, to a file, and one that dangles', async () => {
    mkdirSync(join(dir, 'real'));
    writeFileSync(join(dir, 'real', 'in'), 'i');
    writeFileSync(join(dir, 'f.txt'), 'f');
    symlinkSync(join(dir, 'real'), join(dir, 'dl'));
    symlinkSync(join(dir, 'f.txt'), join(dir, 'fl'));
    symlinkSync(join(dir, 'nowhere'), join(dir, 'gone'));
    for (const [from, to] of [
      ['dl', 'dl2'],
      ['fl', 'fl2'],
      ['gone', 'gone2'],
    ] as const) {
      expect((await ask({ op: 'rename', path: join(dir, from), to: join(dir, to) })).ok, from).toBe(
        true,
      );
    }
    expect(lstatSync(join(dir, 'dl2')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(dir, 'dl2'))).toBe(join(dir, 'real'));
    expect(lstatSync(join(dir, 'fl2')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, 'fl2'), 'utf8')).toBe('f');
    expect(lstatSync(join(dir, 'gone2')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, 'dl'))).toBe(false);
    expect(readFileSync(join(dir, 'f.txt'), 'utf8')).toBe('f');
  });

  it('refuses a rename onto a link, even one that dangles', async () => {
    writeFileSync(join(dir, 'a.txt'), 'a');
    symlinkSync(join(dir, 'nowhere'), join(dir, 'gone'));
    const res = await ask({ op: 'rename', path: join(dir, 'a.txt'), to: join(dir, 'gone') });
    expect(res.error?.code).toBe('exists');
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('a');
  });

  it('refuses a rename onto something that is there, a file or a directory', async () => {
    writeFileSync(join(dir, 'a.txt'), 'a');
    writeFileSync(join(dir, 'b.txt'), 'b');
    mkdirSync(join(dir, 'd1'));
    mkdirSync(join(dir, 'd2'));
    const file = await ask({ op: 'rename', path: join(dir, 'a.txt'), to: join(dir, 'b.txt') });
    const folder = await ask({ op: 'rename', path: join(dir, 'd1'), to: join(dir, 'd2') });
    expect([file.error?.code, folder.error?.code]).toEqual(['exists', 'exists']);
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('b');
  });

  it('refuses a rename of nothing, or to a relative path', async () => {
    expect(
      (await ask({ op: 'rename', path: join(dir, 'none'), to: join(dir, 'x') })).error?.code,
    ).toBe('not_found');
    writeFileSync(join(dir, 'a.txt'), 'a');
    expect((await ask({ op: 'rename', path: join(dir, 'a.txt'), to: 'rel' })).error?.code).toBe(
      'path_invalid',
    );
    expect((await ask({ op: 'rename', path: join(dir, 'a.txt') })).error?.code).toBe(
      'path_invalid',
    );
  });

  it('deletes a file, a link and an empty directory, but never recurses', async () => {
    writeFileSync(join(dir, 'a.txt'), 'a');
    symlinkSync(join(dir, 'a.txt'), join(dir, 'link'));
    mkdirSync(join(dir, 'empty'));
    mkdirSync(join(dir, 'full'));
    writeFileSync(join(dir, 'full', 'x'), 'x');
    for (const name of ['link', 'a.txt', 'empty']) {
      expect((await ask({ op: 'delete', path: join(dir, name) })).ok, name).toBe(true);
    }
    expect((await ask({ op: 'delete', path: join(dir, 'full') })).error?.code).toBe('not_empty');
    expect((await ask({ op: 'delete', path: join(dir, 'gone') })).error?.code).toBe('not_found');
    expect(readdirSync(dir)).toEqual(['full']);
  });
});

describe('places and recent', () => {
  it('offers the places that exist, with the host project folders', async () => {
    mkdirSync(join(dir, '.claude', 'skills'), { recursive: true });
    const project = join(dir, 'proj');
    mkdirSync(project);
    const res = await ask({ op: 'places' }, { home: dir, projects: () => [project] });
    expect(res.home).toBe(dir);
    expect(res.places).toEqual([
      { kind: 'skills', label: 'Skills', path: join(dir, '.claude', 'skills') },
      { kind: 'claude', label: 'Claude settings', path: join(dir, '.claude') },
      { kind: 'project', label: 'proj', path: project },
      { kind: 'home', label: 'Home', path: dir },
      { kind: 'root', label: 'Whole disk', path: '/' },
    ]);
  });

  it('offers project folders most recent first, without home or the whole disk, and at most a screenful', async () => {
    const names = Array.from({ length: 25 }, (_, i) => `p${i}`);
    for (const n of names) mkdirSync(join(dir, n));
    const res = await ask(
      { op: 'places' },
      { home: dir, projects: () => [dir, '/', ...names.map((n) => join(dir, n))] },
    );
    const projects = res.places!.filter((p) => p.kind === 'project');
    expect(projects).toHaveLength(MAX_PROJECT_PLACES);
    expect(projects[0]!.path).toBe(join(dir, 'p0'));
  });

  it('leaves out a place that is not there', async () => {
    const res = await ask({ op: 'places' }, { home: dir });
    expect(res.places?.map((p) => p.kind)).toEqual(['home', 'root']);
  });

  it('answers recent with the host agent-change list', async () => {
    const change = { path: '/a', chatId: 'c1', state: 'done' as const, at: 5 };
    const res = await ask({ op: 'recent' }, { recentChanges: () => [change] });
    expect(res.changes).toEqual([change]);
  });
});

describe('asked by an agent', () => {
  let root: string;
  let patchHome: string;
  let key: string;
  beforeEach(() => {
    root = realpathSync(dir);
    patchHome = join(root, 'patch-home');
    key = join(patchHome, 'local.key');
    mkdirSync(join(root, 'repo'));
    mkdirSync(patchHome);
    writeFileSync(key, 'private');
    writeFileSync(join(root, 'secret.txt'), 'private');
    writeFileSync(join(root, 'repo', 'plain.md'), 'plain');
    symlinkSync(join(root, 'secret.txt'), join(root, 'repo', 'notes.md'));
    symlinkSync(root, join(root, 'repo', 'up'));
  });
  const at = (...names: string[]) => join(root, ...names);
  type Named = Parameters<typeof ask>[0];
  const comesTo = (req: Named) => ask({ ...req, forAgent: 'resolve' }, { patchHome, home: root });
  const run = (req: Named) => ask({ ...req, forAgent: 'run' }, { patchHome });
  const noLongerLeads = (path: string) =>
    `Not run: ${path} no longer leads to the file the person approved. Do not retry blind. Check where it leads now, and ask again if you still need it.`;
  const everyOp: Named[] = (
    ['list', 'read', 'raw', 'head', 'status', 'tail', 'write', 'create', 'mkdir', 'delete'] as const
  ).map((op) => ({ op, tailBytes: 9, content: 'x', baseVersion: contentVersion('private') }));

  it('says where a path really leads, and does nothing', async () => {
    expect(await comesTo({ op: 'read', path: at('repo', 'notes.md') })).toMatchObject({
      ok: true,
      path: at('secret.txt'),
    });
    expect(await comesTo({ op: 'write', path: at('repo', 'up', 'new.md') })).toMatchObject({
      path: at('new.md'),
    });
    // A link is itself what is deleted or moved.
    expect(
      await comesTo({ op: 'delete', path: at('repo', 'up', 'repo', 'notes.md') }),
    ).toMatchObject({ path: at('repo', 'notes.md') });
    expect(
      await comesTo({ op: 'rename', path: at('repo', 'up', 'a'), to: at('repo', 'up', 'b') }),
    ).toMatchObject({ path: at('a'), to: at('b') });
    expect(await comesTo({ op: 'list' })).toMatchObject({ path: root });
    const made = await comesTo({ op: 'create', path: at('made') });
    expect(made).toMatchObject({ ok: true });
    expect(made).not.toHaveProperty('content');
    expect(existsSync(at('made'))).toBe(false);
    expect(existsSync(at('repo', 'notes.md'))).toBe(true);
  });

  it('does nothing to a path that is not where it really leads, whichever the op', async () => {
    // As when a link took the file's place after a person allowed it.
    for (const asked of everyOp) {
      const res = await run({ ...asked, path: at('repo', 'up', 'secret.txt') });
      expect(res, asked.op).toMatchObject({
        ok: false,
        error: { code: 'conflict', message: noLongerLeads(at('repo', 'up', 'secret.txt')) },
      });
      expect(res, asked.op).not.toHaveProperty('content');
    }
    for (const [path, to] of [
      [at('repo', 'up', 'secret.txt'), at('moved')],
      [at('secret.txt'), at('repo', 'up', 'moved')],
    ]) {
      expect(await run({ op: 'rename', path, to })).toMatchObject({
        error: {
          code: 'conflict',
          message: expect.stringContaining('no longer leads to the file'),
        },
      });
    }
    expect(readFileSync(at('secret.txt'), 'utf8')).toBe('private');
    expect(await run({ op: 'read', path: at('secret.txt') })).toMatchObject({ content: 'private' });
  });

  it('never reaches a key file, by name, by link or by moving what holds it', async () => {
    symlinkSync(key, at('repo', 'innocent.md'));
    const ways = [key, at('repo', 'innocent.md'), at('repo', 'up', 'patch-home', 'local.key')];
    for (const forAgent of [comesTo, run]) {
      for (const asked of everyOp) {
        for (const path of ways) {
          // Made or moved by name, a link to a key is still refused.
          const res = await forAgent({ ...asked, path });
          expect(res, `${asked.op} ${path}`).toMatchObject({
            ok: false,
            error: { code: 'permission_denied' },
          });
        }
      }
      for (const [path, to] of [
        [key, at('moved')],
        [patchHome, at('moved')],
        [at('repo', 'plain.md'), key],
      ]) {
        expect(await forAgent({ op: 'rename', path, to }), `${path} ${to}`).toMatchObject({
          error: { code: 'permission_denied' },
        });
      }
    }
    expect(readFileSync(key, 'utf8')).toBe('private');
  });

  it('runs git in the folder that was judged', async () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', at('repo'), '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    git('init', '-q');
    git('add', 'plain.md');
    git('commit', '-qm', 'one', '--no-verify');
    writeFileSync(at('repo', 'plain.md'), 'edited');
    expect(await run({ op: 'head', path: at('repo', 'plain.md') })).toMatchObject({
      hasBaseline: true,
      content: 'plain',
    });
    const { changed } = await run({ op: 'status', path: at('repo') });
    expect(changed).toContain(at('repo', 'plain.md'));
  });

  describe('while a link takes the place of the folder', () => {
    const SAFE = 'plain';
    /** `work` holds what was approved, `private` the same names with other contents. */
    beforeEach(() => {
      for (const [folder, content] of [
        ['work', SAFE],
        ['private', 'private'],
      ] as const) {
        mkdirSync(at(folder, 'empty'), { recursive: true });
        writeFileSync(at(folder, 'f'), content);
        writeFileSync(at(folder, `only-in-${folder}`), content);
      }
    });
    const tree = (folder: string) =>
      readdirSync(at(folder)).map((n) => [
        n,
        lstatSync(at(folder, n)).isFile() ? readFileSync(at(folder, n), 'utf8') : '',
      ]);
    /**
     * Runs what is asked, and puts the link there once `calls` calls of `name` have answered. Whenever that is,
     * what the link leads to is neither shown nor touched.
     */
    const flippedAfter = async (
      name: 'realpath' | 'open' | 'isOpenAt',
      calls: number,
      { path, to, ...rest }: Named,
    ) => {
      const act = () => {
        renameSync(at('work'), at('work.was'));
        symlinkSync(at('private'), at('work'));
      };
      Object.assign(midway, { name, calls, act });
      const before = tree('private');
      const res = await run({ ...rest, path: at(path!), ...(to && { to: at(to) }) });
      expect(lstatSync(at('work')).isSymbolicLink()).toBe(true);
      expect(JSON.stringify(res)).not.toMatch(/only-in-private|"private"|cHJpdmF0ZQ/);
      expect(tree('private')).toEqual(before);
      return res;
    };
    const ops: Named[] = [
      { op: 'list', path: 'work' },
      { op: 'read', path: 'work/f' },
      { op: 'raw', path: 'work/f' },
      { op: 'tail', path: 'work/f', tailBytes: 99 },
      { op: 'head', path: 'work/f' },
      { op: 'status', path: 'work' },
      { op: 'write', path: 'work/f', content: 'new', baseVersion: contentVersion(SAFE) },
      // As one who knows what the private file says would.
      { op: 'write', path: 'work/f', content: 'new', baseVersion: contentVersion('private') },
      { op: 'create', path: 'work/made' },
      { op: 'mkdir', path: 'work/made' },
      { op: 'delete', path: 'work/f' },
      { op: 'delete', path: 'work/empty' },
      { op: 'rename', path: 'work/f', to: 'moved' },
      { op: 'rename', path: 'repo/plain.md', to: 'work/moved' },
    ];

    const refused = (res: Response) => {
      expect(res).toMatchObject({
        ok: false,
        error: { code: 'conflict', message: expect.stringContaining('no longer leads to') },
      });
      expect(tree('work.was').map(([name]) => name)).toEqual(['empty', 'f', 'only-in-work']);
    };
    const stayed = (asked: Named, res: Response) => {
      if (['read', 'tail'].includes(asked.op)) expect(res.content).toBe(SAFE);
      if (asked.op === 'list') {
        expect(res.entries!.map((e) => e.name)).toEqual(['empty', 'f', 'only-in-work']);
      }
      if (asked.op === 'create' || asked.op === 'mkdir') {
        expect(existsSync(at('work.was', 'made'))).toBe(true);
      }
    };

    it.each(ops)('$op $path does nothing, once its path was judged', async (asked) => {
      refused(await flippedAfter('realpath', asked.to === undefined ? 1 : 2, asked));
    });

    it.each(ops)('$op $path, opened but not yet looked at', async (asked) => {
      const res = await flippedAfter('open', 1, asked);
      // Linux says where it is only after the open, when one moved since looks like one reached by a link.
      if (process.platform === 'darwin') stayed(asked, res);
      else refused(res);
    });

    it.each(ops)('$op $path stays with the one it opened and found in place', async (asked) => {
      stayed(asked, await flippedAfter('isOpenAt', 1, asked));
    });
  });

  it('leaves a person’s own requests as they were', async () => {
    const res = await ask({ op: 'read', path: at('repo', 'notes.md') }, { patchHome });
    expect(res).toMatchObject({ ok: true, path: at('repo', 'notes.md'), content: 'private' });
  });
});
