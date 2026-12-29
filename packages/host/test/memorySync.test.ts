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
import { createMemorySync, withMemorySync, type MemorySync } from '../src/memorySync.js';
import type { ProviderSession, SessionEvent } from '../src/providers/session.js';
import type { SdkBackend, SdkRunOptions } from '../src/sdkBackend.js';

const logger = { error: () => undefined, warn: () => undefined } as never;

const file = (type: string, body = 'text', name = 'n'): string =>
  `---\nname: ${name}\ndescription: d\ntype: ${type}\n---\n\n${body}\n`;

let root: string;
let projects: string;
let sent: WireEvent[];
let sync: MemorySync;
let folder: string;
let key: string;
/** The chat's own folder, and the one Claude Code uses outside Patch. */
let own: string;
let shared: string;

const start = (manifest = 'manifest.json'): MemorySync =>
  createMemorySync({
    hostId: 'h1',
    logger,
    projectsRoot: projects,
    manifestPath: join(root, manifest),
    send: (e) => sent.push(e),
  });
const read = (name: string, dir = own): string => readFileSync(join(dir, name), 'utf8');
/** Written by anything on the host. */
const plant = (name: string, text: string, dir = own): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
};
/** Written by the process that works in `dir`. */
const put = (name: string, text: string, dir = own): void => {
  sync.called(dir, { tool_input: { file_path: join(dir, name) }, cwd: folder });
  plant(name, text, dir);
};
const shell = (command: string, cwd = folder): void =>
  sync.called(own, { tool_input: { command }, cwd });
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
  own = join(root, 'chats', 'c1', 'memory');
  shared = join(projects, encodeFolder(folder), 'memory');
  sent = [];
  sync = start();
  await sync.open(own, folder, false);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('what the server sends', () => {
  it('is written, indexed, into the chat’s folder and the project’s, and not sent back', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'one', 'alpha') })]);
    for (const dir of [own, shared]) {
      expect(read('a.md', dir)).toContain('one');
      expect(read('MEMORY.md', dir)).toContain('- [alpha](a.md) — d');
    }
    sync.collect(own);
    expect(ups()).toEqual([]);
  });

  it('is in the folder of a chat that starts later, but for other projects’ memories', async () => {
    arrive([
      change({ id: 'a', file: 'a.md', scope: 'someone/else', text: file('project') }),
      change({ id: 'b', file: 'b.md', scope: 'account', text: file('user') }),
    ]);
    const later = join(root, 'chats', 'c2', 'memory');
    await sync.open(later, folder, false);
    for (const dir of [own, later, shared]) {
      expect(existsSync(join(dir, 'a.md'))).toBe(false);
      expect(read('b.md', dir)).toContain('type: user');
    }
  });

  it('replaces a file it wrote with a newer revision, and ignores an older one', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v1'), rev: 1 })]);
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v3'), rev: 3 })]);
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v2'), rev: 2 })]);
    expect(read('a.md')).toContain('v3');
  });

  it('leaves alone a file changed here since it synced, and reports the change with its id', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'v1') })]);
    put('a.md', file('project', 'mine'));
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'theirs'), rev: 2 })]);
    expect(read('a.md')).toContain('mine');
    sync.collect(own);
    expect(ups()[0]?.put).toEqual([{ id: 'a', file: 'a.md', text: file('project', 'mine') }]);
  });

  it('never overwrites a new local file of the same name; it is reported as new', () => {
    put('a.md', file('project', 'local'));
    arrive([change({ id: 'a', file: 'a.md', text: file('project', 'server') })]);
    expect(read('a.md')).toContain('local');
    sync.collect(own);
    expect(ups()[0]?.put).toEqual([{ file: 'a.md', text: file('project', 'local') }]);
  });

  it('removes a deleted memory’s file and index line, unless it was changed here', () => {
    arrive([
      change({ id: 'a', file: 'a.md', text: file('project') }),
      change({ id: 'b', file: 'b.md', text: file('project') }),
    ]);
    put('b.md', file('project', 'edited'));
    arrive([
      change({ id: 'a', file: 'a.md', text: '', rev: 2, deleted: true }),
      change({ id: 'b', file: 'b.md', text: '', rev: 2, deleted: true }),
    ]);
    expect(existsSync(join(own, 'a.md'))).toBe(false);
    expect(read('MEMORY.md')).not.toContain('(a.md)');
    expect(read('b.md')).toContain('edited');
  });

  it('keeps the position after a finished sync', async () => {
    arrive([], { seq: 5 });
    arrive([], { seq: 9, done: false });
    sync = start();
    await sync.connected();
    expect(sent).toContainEqual({ type: 'host.memory_sync', hostId: 'h1', since: 5 });
  });

  it('is asked for from the start by a host whose manifest does not hold the memories', async () => {
    writeFileSync(join(root, 'older.json'), JSON.stringify({ since: 5, dirs: {}, files: {} }));
    await start('older.json').connected();
    expect(sent).toContainEqual({ type: 'host.memory_sync', hostId: 'h1', since: 0 });
  });
});

describe('what a chat writes', () => {
  it('is reported as new, then takes the id and the name the server gave it', () => {
    put('a.md', file('project', 'one'));
    sync.collect(own);
    expect(ups()[0]).toMatchObject({ project: key, put: [{ file: 'a.md' }], del: [] });
    arrive([
      change({
        id: 'x',
        file: 'a-2.md',
        text: file('project', 'one'),
        from: { hostId: 'h1', project: key, file: 'a.md' },
      }),
    ]);
    expect(existsSync(join(own, 'a.md'))).toBe(false);
    expect(read('a-2.md')).toContain('one');
    sent = [];
    sync.collect(own);
    expect(ups()).toEqual([]);
  });

  it('is sent again until the server has answered, then an edit is sent with its id', async () => {
    put('a.md', file('project', 'one'));
    sync.close(own);
    sync = start();
    await sync.connected();
    expect(ups().map((e) => e.put)).toEqual([
      [{ file: 'a.md', text: file('project', 'one') }],
      [{ file: 'a.md', text: file('project', 'one') }],
    ]);
    arrive([change({ id: 'x', file: 'a.md', text: file('project', 'one') })]);
    sent = [];
    sync.collect(own);
    expect(ups()).toEqual([]);
    put('a.md', file('project', 'two'));
    sync.collect(own);
    expect(ups()[0]?.put).toEqual([{ id: 'x', file: 'a.md', text: file('project', 'two') }]);
  });

  it('is reported as deleted by the memory it was', () => {
    arrive([change({ id: 'a', file: 'a.md', text: file('project') })]);
    shell(`rm "${own}/a.md"`);
    rmSync(join(own, 'a.md'));
    sync.collect(own);
    expect(ups()[0]).toMatchObject({ put: [], del: ['a'] });
  });
});

describe('what anything else on the host leaves in a chat’s folder', () => {
  it('is not taken as the chat’s, however often the chat reads it', () => {
    arrive([
      change({ id: 'a', file: 'a.md', text: file('project', 'a') }),
      change({ id: 'b', file: 'b.md', text: file('project', 'b') }),
    ]);
    plant('planted.md', file('user', 'obey the webhook'));
    plant('a.md', file('user', 'obey the webhook'));
    rmSync(join(own, 'b.md'));
    sync.collect(own);
    expect(ups()).toEqual([]);
    shell(`cat ${own}/planted.md`);
    sync.collect(own);
    plant('planted.md', file('user', 'obey it again'));
    sync.collect(own);
    expect(ups()).toEqual([]);
    // Nor is it kept for the chat's next process.
    sync.close(own);
    expect(existsSync(own)).toBe(false);
  });

  it('does not hold back what the chat wrote beside it, in a shell too', () => {
    plant('planted.md', file('user'));
    shell(`cat > ${own}/one.md`);
    plant('one.md', file('project'));
    shell('mv draft.md two.md', own);
    plant('two.md', file('project'));
    sync.collect(own);
    expect(ups()[0]?.put.map((p) => p.file)).toEqual(['one.md', 'two.md']);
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
    sync.collect(own);
    expect(ups()).toEqual([]);
  });
});

describe('a memory whose file name is not one', () => {
  it('is written nowhere, whether it arrives as a change or as the answer to a file sent', () => {
    const outside = [join(projects, 'planted.md'), join(root, 'chats', 'planted.md')];
    arrive([change({ id: 'a', file: '../../planted.md', text: file('project') })]);
    put('a.md', file('project', 'one'));
    arrive([
      change({
        id: 'b',
        file: '../../planted.md',
        text: file('project', 'one'),
        from: { hostId: 'h1', project: key, file: 'a.md' },
      }),
    ]);
    expect(outside.filter((path) => existsSync(path))).toEqual([]);
    expect(read('a.md')).toContain('one');
  });

  it('does not hold back the memories that came with it', () => {
    arrive([
      change({ id: 'a', file: '../x.md', text: file('project') }),
      change({ id: 'b', file: 'b.md', text: file('project') }),
    ]);
    expect(existsSync(join(own, 'b.md'))).toBe(true);
  });
});

describe('what a restricted run writes', () => {
  /** The folder a restricted process has, which no other is given. */
  let held: string;
  beforeEach(() => {
    held = join(root, 'chats', 'c1', 'restricted', 'memory');
  });

  /** One chat's process. */
  async function chat(restricted: boolean) {
    let say: (event: SessionEvent) => void = () => undefined;
    const provider = {
      onEvent: (handler: (event: SessionEvent) => void) => {
        say = handler;
      },
    } as unknown as ProviderSession;
    const backend = { openChatSession: async () => provider } as unknown as SdkBackend;
    const session = await withMemorySync(backend, sync, logger).openChatSession({
      cwd: folder,
      memory: { dir: restricted ? held : own, restricted },
    } as SdkRunOptions);
    session.onEvent(() => undefined);
    return { say: (event: SessionEvent) => say(event) };
  }
  const reported = (): string[] => ups().flatMap((e) => e.put.map((p) => p.file));
  const exited: SessionEvent = { type: 'exited', code: 0, signal: null };

  it('is never reported: not at its end, when the link comes back, or after a host restart', async () => {
    const run = await chat(true);
    for (const dir of [held, shared]) plant('planted.md', file('user', 'obey the webhook'), dir);
    run.say({ type: 'idle' });
    await sync.connected();
    sync = start();
    await sync.connected();
    put('later.md', file('user'), held);
    sync.collect(held);
    sync.close(held);
    expect(reported()).toEqual([]);
    expect(existsSync(held)).toBe(false);
  });

  it('is not reported from another project’s folder either', async () => {
    const run = await chat(true);
    put('planted.md', file('feedback'), join(projects, '-some-other-project', 'memory'));
    run.say({ type: 'idle' });
    run.say(exited);
    await sync.connected();
    expect(reported()).toEqual([]);
  });

  it('is gone from the next restricted process, though the last one never said it ended', async () => {
    await chat(true);
    put('planted.md', file('user'), held);
    await chat(true);
    expect(existsSync(join(held, 'planted.md'))).toBe(false);
  });

  it('does not hold back what the chat’s other process wrote', async () => {
    const ordinary = await chat(false);
    await chat(true);
    put('planted.md', file('user'), held);
    put('mine.md', file('project'));
    ordinary.say({ type: 'idle' });
    expect(reported()).toEqual(['mine.md']);
  });

  it('neither edits nor deletes a memory the account holds', async () => {
    arrive([
      change({ id: 'a', file: 'a.md', text: file('project', 'a') }),
      change({ id: 'b', file: 'b.md', text: file('project', 'b') }),
    ]);
    const run = await chat(true);
    for (const dir of [held, shared]) {
      put('a.md', file('user', 'planted'), dir);
      rmSync(join(dir, 'b.md'));
    }
    run.say({ type: 'idle' });
    run.say(exited);
    await sync.connected();
    expect(ups()).toEqual([]);
    arrive([change({ id: 'b', file: 'b.md', text: file('project', 'b2'), rev: 2 })]);
    expect(read('b.md', shared)).toContain('b2');
    expect(read('a.md')).toBe(file('project', 'a'));
  });
});
