// The account's memories (spec/01 § Memories): the store's rules for who owns
// a file, and the REST and host-link doors over it.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { MemoryChangesEvent, WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { MemoryStore } from '../src/memories.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-memories-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const file = (type: string, body = 'text', name = 'n'): string =>
  `---\nname: ${name}\ndescription: d\ntype: ${type}\n---\n\n${body}\n`;
const origin = { hostId: 'h1', project: 'github.com/o/r' };

describe('MemoryStore', () => {
  it('keeps a user memory for the account and any other for its project', () => {
    const store = new MemoryStore(join(dir, 'm.jsonl'));
    const [mine] = store.put(origin, { file: 'a.md', text: file('user') });
    const [project] = store.put(origin, { file: 'b.md', text: file('project') });
    expect(mine?.scope).toBe('account');
    expect(project?.scope).toBe('github.com/o/r');
  });

  it('keeps a second file under the same name as name-2.md, never overwriting', () => {
    const store = new MemoryStore(join(dir, 'm.jsonl'));
    store.put(origin, { file: 'a.md', text: file('project', 'one') });
    const [second] = store.put(
      { ...origin, hostId: 'h2' },
      {
        file: 'a.md',
        text: file('project', 'two'),
      },
    );
    const [third] = store.put(origin, { file: 'a.md', text: file('project', 'three') });
    expect([second?.file, third?.file]).toEqual(['a-2.md', 'a-3.md']);
    expect(second?.from).toEqual({ hostId: 'h2', project: origin.project, file: 'a.md' });
  });

  it('answers a file it already holds with the same id and changes nothing', () => {
    const store = new MemoryStore(join(dir, 'm.jsonl'));
    const [first] = store.put(origin, { file: 'a.md', text: file('feedback') });
    const seq = store.seq;
    const [again] = store.put(
      { ...origin, project: 'other' },
      {
        file: 'a.md',
        text: file('feedback'),
      },
    );
    expect(again?.id).toBe(first?.id);
    expect(store.seq).toBe(seq);
  });

  it('lets the last write to a memory win, in the order the server received them', () => {
    const store = new MemoryStore(join(dir, 'm.jsonl'));
    const [created] = store.put(origin, { file: 'a.md', text: file('project', 'start') });
    store.put(origin, { id: created!.id, file: 'a.md', text: file('project', 'from h1') });
    store.put(
      { ...origin, hostId: 'h2' },
      {
        id: created!.id,
        file: 'a.md',
        text: file('project', 'from h2'),
      },
    );
    expect(store.get(created!.id)?.body).toBe('from h2\n');
    expect(store.changesSince(0)[0]?.rev).toBe(3);
  });

  it('moves a memory whose type changed to the account, leaving a tombstone behind', () => {
    const store = new MemoryStore(join(dir, 'm.jsonl'));
    const [created] = store.put(origin, { file: 'a.md', text: file('project') });
    const changes = store.put(origin, { id: created!.id, file: 'a.md', text: file('user') });
    expect(changes.map((c) => [c.scope, c.deleted === true])).toEqual([
      [origin.project, true],
      ['account', false],
    ]);
  });

  it('tells a host that was away of a deletion, and reads back after a restart', () => {
    const path = join(dir, 'm.jsonl');
    const store = new MemoryStore(path);
    const [a] = store.put(origin, { file: 'a.md', text: file('project') });
    store.put(origin, { file: 'b.md', text: file('project') });
    const seen = store.seq;
    store.delete(a!.id);
    expect(store.changesSince(seen).map((c) => [c.id, c.deleted])).toEqual([[a!.id, true]]);
    const again = new MemoryStore(path);
    expect(again.seq).toBe(store.seq);
    expect(again.list({ offset: 0, limit: 50 }).total).toBe(1);
  });

  it('keeps one line per memory once reopened', () => {
    const path = join(dir, 'm.jsonl');
    const store = new MemoryStore(path);
    const [a] = store.put(origin, { file: 'a.md', text: file('project', '1') });
    for (let i = 2; i < 10; i++) store.edit(a!.id, `${i}`);
    new MemoryStore(path);
    expect(readFileSync(path, 'utf8').split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('pages a thousand memories and filters them without reading them all out', () => {
    const store = new MemoryStore(join(dir, 'm.jsonl'));
    for (let i = 0; i < 1000; i++) {
      store.put(
        { hostId: 'h1', project: i % 2 === 0 ? 'p/even' : 'p/odd' },
        { file: `m${i}.md`, text: file('project', `body ${i}`, `m${i}`) },
      );
    }
    const page = store.list({ offset: 50, limit: 50 });
    expect(page.entries).toHaveLength(50);
    expect(page.total).toBe(1000);
    expect(page.scopes).toEqual([
      { scope: 'p/even', count: 500 },
      { scope: 'p/odd', count: 500 },
    ]);
    expect(store.list({ scope: 'p/odd', q: 'body 99', offset: 0, limit: 50 }).total).toBe(6);
  });
});

async function setup() {
  const user = generateUserKeypair(() => new Uint8Array(32).fill(77));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({ surfaceId: 'srf-a', surfaceKind: 'web', label: 'web', issuedAt: 1 });
  const jwt = await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 'srf-a',
    surfaceKind: 'web',
    label: 'web',
  });
  const hostLink = new InProcessHostLink();
  hostLink.addOnlineHost('h2');
  const built = await buildAll({
    logger: false as never,
    registry,
    hostLink,
    jobsWatch: false,
  });
  const call = (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    built.app.inject({ method, url, headers: { authorization: `Bearer ${jwt}` }, payload });
  const changesTo = (hostId: string): MemoryChangesEvent[] =>
    hostLink.sent
      .filter((s) => s.hostId === hostId && s.event.type === 'memory.changes')
      .map((s) => s.event as MemoryChangesEvent);
  const up = (
    hostId: string,
    project: string,
    put: { id?: string; file: string; text: string }[],
    del: string[] = [],
  ) => hostLink.emit({ type: 'host.memory_up', hostId, project, put, del } as WireEvent, hostId);
  const sync = async (hostId: string, since: number, scope?: string) =>
    await hostLink.emit(
      { type: 'host.memory_sync', hostId, since, ...(scope ? { scope } : {}) } as WireEvent,
      hostId,
    );
  return { built, hostLink, call, changesTo, up, sync };
}

describe('memories over the host link and REST', () => {
  it('writes a file one host found to every linked host, naming where it came from', async () => {
    const { built, call, changesTo, up } = await setup();
    try {
      await up('d1', 'p/x', [{ file: 'a.md', text: file('project', 'hello', 'a') }]);
      for (const hostId of ['d1', 'h2']) {
        const [event] = changesTo(hostId);
        expect(event?.entries[0]).toMatchObject({
          file: 'a.md',
          scope: 'p/x',
          from: { hostId: 'd1', project: 'p/x', file: 'a.md' },
        });
      }
      const list = (await call('GET', '/api/memories')).json();
      expect(list).toMatchObject({ total: 1, entries: [{ name: 'a', memoryType: 'project' }] });
    } finally {
      await built.app.close();
    }
  });

  it('refuses a file whose name leaves the memory folder, and keeps the rest of the frame', async () => {
    const { built, call, changesTo, up } = await setup();
    try {
      const text = file('user', 'planted', 'x');
      await up('d1', 'p/x', [
        { file: '../../../../.config/systemd/user/x.service', text },
        { file: '../x.md', text },
        { file: 'MEMORY.md', text },
        { file: 'a.md', text: file('project', 'hello', 'a') },
      ]);
      expect(changesTo('h2').flatMap((e) => e.entries.map((c) => c.file))).toEqual(['a.md']);
      expect((await call('GET', '/api/memories')).json()).toMatchObject({ total: 1 });
    } finally {
      await built.app.close();
    }
  });

  it('sends a host only what changed after the position it names, in batches that end', async () => {
    const { built, changesTo, up, sync } = await setup();
    try {
      await up('d1', 'p/x', [{ file: 'a.md', text: file('project', '1', 'a') }]);
      const after = changesTo('h2')[0]!.seq;
      await up('d1', 'p/x', [{ file: 'b.md', text: file('project', '2', 'b') }]);
      await sync('h2', after);
      const reply = changesTo('h2').at(-1)!;
      expect(reply.entries.map((e) => e.file)).toEqual(['b.md']);
      expect(reply.done).toBe(true);
      await sync('h2', 0, 'p/x');
      expect(changesTo('h2').at(-1)).toMatchObject({ scope: 'p/x', done: true });
      expect(changesTo('h2').at(-1)!.entries).toHaveLength(2);
    } finally {
      await built.app.close();
    }
  });

  it('edits and deletes from a surface, each reaching the hosts', async () => {
    const { built, call, changesTo, up } = await setup();
    try {
      await up('d1', 'p/x', [{ file: 'a.md', text: file('project', 'old', 'a') }]);
      const id = changesTo('h2')[0]!.entries[0]!.id;
      expect((await call('PUT', `/api/memories/${id}`, { body: 'new' })).statusCode).toBe(200);
      expect(changesTo('h2').at(-1)!.entries[0]!.text).toContain('new');
      expect(changesTo('h2').at(-1)!.entries[0]!.text).toContain('name: a');
      expect((await call('DELETE', `/api/memories/${id}`)).statusCode).toBe(200);
      expect(changesTo('h2').at(-1)!.entries[0]).toMatchObject({ id, deleted: true });
      expect((await call('DELETE', `/api/memories/${id}`)).statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });
});
