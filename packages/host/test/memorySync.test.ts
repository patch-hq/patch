// Claude Code's memories kept in step with the account's (spec/02 § Memories).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { MemoryChange, MemoryChangesEvent, WireEvent } from '@patch/wire';
import { encodeFolder } from '../src/history.js';
import { createMemorySync, type MemorySync } from '../src/memorySync.js';

const file = (type: string, body = 'text', name = 'n'): string =>
  `---\nname: ${name}\ndescription: d\ntype: ${type}\n---\n\n${body}\n`;

let root: string;
let projects: string;
let sent: WireEvent[];
let sync: MemorySync;
let folder: string;
let key: string;
let dir: string;

const memoryDir = (): string => join(projects, dir, 'memory');
const read = (name: string): string => readFileSync(join(memoryDir(), name), 'utf8');
const change = (
  c: Partial<MemoryChange> & Pick<MemoryChange, 'id' | 'file' | 'text'>,
): MemoryChange => ({
  scope: key,
  rev: 1,
  ...c,
});
const arrive = (entries: MemoryChange[], extra: Partial<MemoryChangesEvent> = {}): void =>
  sync.apply({ type: 'memory.changes', seq: 7, entries, done: true, ...extra });
const ups = (): Extract<WireEvent, { type: 'host.memory_up' }>[] =>
  sent.filter(
    (e): e is Extract<WireEvent, { type: 'host.memory_up' }> => e.type === 'host.memory_up',
  );

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-memory-sync-')));
  projects = join(root, 'projects');
  folder = join(root, 'work', 'my-project');
  mkdirSync(folder, { recursive: true });
  key = basename(folder);
  dir = encodeFolder(folder);
  sent = [];
  sync = createMemorySync({
    hostId: 'h1',
    logger: { error: () => undefined } as never,
    projectsRoot: projects,
    manifestPath: join(root, 'manifest.json'),
    send: (e) => sent.push(e),
  });
  await sync.prepare(folder);
  sent = [];
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('a project this host has not held memories for', () => {
  it('asks for its memories and the account’s once, not for every turn', async () => {
    const other = join(root, 'work', 'other');
    mkdirSync(other, { recursive: true });
    await sync.prepare(other);
    await sync.prepare(other);
    expect(sent).toEqual([
      { type: 'host.memory_sync', hostId: 'h1', since: 0, scope: 'other' },
      { type: 'host.memory_sync', hostId: 'h1', since: 0, scope: 'account' },
    ]);
  });
});

describe('what the server sends', () => {
  it('is written into the project it belongs to, indexed, and not sent back', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'one', 'alpha') })]);
    expect(read('a.md')).toContain('one');
    expect(read('MEMORY.md')).toContain('- [alpha](a.md) — d');
    sync.afterTurn(folder);
    expect(ups()).toEqual([]);
  });

  it('leaves out a project it holds no folder for, and puts the account’s in every folder', () => {
    arrive([
      change({ id: 'a', file: 'a.md', scope: 'someone/else', text: file('project') }),
      change({ id: 'b', file: 'b.md', scope: 'account', text: file('user') }),
    ]);
    expect(existsSync(join(memoryDir(), 'a.md'))).toBe(false);
    expect(read('b.md')).toContain('type: user');
  });

  it('replaces a file it wrote with a newer revision, and ignores an older one', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v1'), rev: 1 })]);
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v3'), rev: 3 })]);
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v2'), rev: 2 })]);
    expect(read('a.md')).toContain('v3');
  });

  it('leaves alone a file changed here since it synced, and reports the change with its id', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v1') })]);
    writeFileSync(join(memoryDir(), 'a.md'), file('project', 'mine'));
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'theirs'), rev: 2 })]);
    expect(read('a.md')).toContain('mine');
    sync.afterTurn(folder);
    expect(ups()[0]?.put).toEqual([{ id: 'a', file: 'a.md', text: file('project', 'mine') }]);
  });

  it('never overwrites a new local file of the same name; it is reported as new', () => {
    mkdirSync(memoryDir(), { recursive: true });
    writeFileSync(join(memoryDir(), 'a.md'), file('project', 'local'));
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'server') })]);
    expect(read('a.md')).toContain('local');
    sync.afterTurn(folder);
    expect(ups()[0]?.put).toEqual([{ file: 'a.md', text: file('project', 'local') }]);
  });

  it('removes a deleted memory’s file and index line, unless it was changed here', () => {
    arrive([
      change({ id: 'a', file: 'a.md', text: file('project') }),
      change({ id: 'b', file: 'b.md', text: file('project') }),
    ]);
    writeFileSync(join(memoryDir(), 'b.md'), file('project', 'edited'));
    arrive([
      change({ id: 'a', file: 'a.md', text: '', rev: 2, deleted: true }),
      change({ id: 'b', file: 'b.md', text: '', rev: 2, deleted: true }),
    ]);
    expect(existsSync(join(memoryDir(), 'a.md'))).toBe(false);
    expect(read('MEMORY.md')).not.toContain('(a.md)');
    expect(read('b.md')).toContain('edited');
  });

  it('keeps the position after a finished sync, but not after one asked for one project', () => {
    arrive([], { seq: 5 });
    arrive([], { seq: 9, scope: key });
    sync = createMemorySync({
      hostId: 'h1',
      logger: { error: () => undefined } as never,
      projectsRoot: projects,
      manifestPath: join(root, 'manifest.json'),
      send: (e) => sent.push(e),
    });
    return sync.connected().then(() => {
      expect(sent).toContainEqual({ type: 'host.memory_sync', hostId: 'h1', since: 5 });
    });
  });
});

describe('what Claude Code writes', () => {
  it('is reported as new, then takes the id and the name the server gave it', async () => {
    mkdirSync(memoryDir(), { recursive: true });
    writeFileSync(join(memoryDir(), 'a.md'), file('project', 'one'));
    sync.afterTurn(folder);
    expect(ups()[0]).toMatchObject({ project: key, put: [{ file: 'a.md' }], del: [] });
    arrive([
      change({
        id: 'x',
        file: 'a-2.md',
        text: file('project', 'one'),
        from: { hostId: 'h1', project: key, file: 'a.md' },
      }),
    ]);
    expect(existsSync(join(memoryDir(), 'a.md'))).toBe(false);
    expect(read('a-2.md')).toContain('one');
    sent = [];
    sync.afterTurn(folder);
    expect(ups()).toEqual([]);
  });

  it('is not sent again once the server has answered, and an edit is sent with its id', () => {
    mkdirSync(memoryDir(), { recursive: true });
    writeFileSync(join(memoryDir(), 'a.md'), file('project', 'one'));
    arrive([
      change({
        id: 'x',
        file: 'a.md',
        text: file('project', 'one'),
        from: { hostId: 'h1', project: key, file: 'a.md' },
      }),
    ]);
    sync.afterTurn(folder);
    expect(ups()).toEqual([]);
    writeFileSync(join(memoryDir(), 'a.md'), file('project', 'two'));
    sync.afterTurn(folder);
    expect(ups()[0]?.put).toEqual([{ id: 'x', file: 'a.md', text: file('project', 'two') }]);
  });

  it('reports a file Claude Code deleted by the memory it was', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project') })]);
    rmSync(join(memoryDir(), 'a.md'));
    sync.afterTurn(folder);
    expect(ups()[0]).toMatchObject({ put: [], del: ['a'] });
  });

  it('is read for every folder when the link comes up, before asking what changed', async () => {
    mkdirSync(memoryDir(), { recursive: true });
    writeFileSync(join(memoryDir(), 'a.md'), file('project'));
    const fresh = createMemorySync({
      hostId: 'h1',
      logger: { error: () => undefined } as never,
      projectsRoot: projects,
      manifestPath: join(root, 'other-manifest.json'),
      send: (e) => sent.push(e),
    });
    await fresh.connected();
    expect(sent.map((e) => e.type)).toEqual(['host.memory_up', 'host.memory_sync']);
    expect(ups()[0]).toMatchObject({ project: key, put: [{ file: 'a.md' }] });
  });
});

describe('a thousand memories', () => {
  it('are written in one pass and leave nothing to report', () => {
    const entries = Array.from({ length: 1000 }, (_, i) =>
      change({ id: `m${i}`, file: `m${i}.md`, text: file('project', `body ${i}`, `m${i}`) }),
    );
    arrive(entries);
    expect(
      read('MEMORY.md')
        .split('\n')
        .filter((l) => l.startsWith('- [')),
    ).toHaveLength(1000);
    sync.afterTurn(folder);
    expect(ups()).toEqual([]);
  });
});
