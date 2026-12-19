// Tasks, end to end (spec/04 § Tasks, spec/03 § Tasks): a surface's `tasks.op`
// changes the server-owned list, which fans out to every surface as
// `tasks.state`; a late joiner gets the list on connect; ticking a task off
// archives its chats through their hosts; a spawn naming a task files the new
// chat under it and never shows the host the field.

import { observe } from './helpers/observe.js';
import { describe, it, expect, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { turnStarted } from './support/turn-facts.js';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential, type UserKeypair } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { TaskStore, TaskOpError } from '../src/tasks.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

interface TestCtx {
  dir: string;
  user: UserKeypair;
  registry: Registry;
  hostLink: InProcessHostLink;
  built: BuiltApp;
  url: string;
  clientFor: (surfaceId: string) => Promise<WireTestClient>;
  restJwt: () => Promise<string>;
}

async function setUp(): Promise<TestCtx> {
  const dir = mkdtempSync(join(tmpdir(), 'patch-tasks-e2e-'));
  const user = generateUserKeypair(() => new Uint8Array(32).fill(31));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({ surfaceId: 'srf-a', surfaceKind: 'web', label: 'a', issuedAt: 1 });
  registry.upsertSurface({ surfaceId: 'srf-b', surfaceKind: 'web', label: 'b', issuedAt: 1 });
  registry.upsertSurface({ surfaceId: 'srf-c', surfaceKind: 'mobile', label: 'c', issuedAt: 1 });
  registry.upsertSurface({
    surfaceId: 'srf-rest',
    surfaceKind: 'terminal',
    label: 'cli',
    issuedAt: 1,
  });
  registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
  const hostLink = new InProcessHostLink();
  const built = await buildAll({ logger: false, registry, hostLink });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as AddressInfo;
  const url = `ws://127.0.0.1:${addr.port}/ws`;

  async function clientFor(surfaceId: string): Promise<WireTestClient> {
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind: surfaceId === 'srf-c' ? 'mobile' : 'web',
      label: surfaceId,
    });
    const client = new WireTestClient({ url, auth: jwt });
    const online = client.waitFor('auth.ok');
    await client.connect();
    await online;
    return client;
  }

  async function restJwt(): Promise<string> {
    return mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-rest',
      surfaceKind: 'terminal',
      label: 'cli',
    });
  }

  return { dir, user, registry, hostLink, built, url, clientFor, restJwt };
}

async function seedChat(
  ctx: TestCtx,
  chatId: string,
  status: 'active' | 'archived' | 'deleted',
  activity: 'idle' | 'running' = 'idle',
): Promise<void> {
  const reg = { observe: (e: object) => observe(ctx.built.chatState, e) };
  await reg.observe({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/x' });
  await reg.observe({
    type: 'chat.state',
    permissionMode: 'bypassPermissions',
    chatId,
    status,
    pinned: false,
    pinnedAt: null,
    lastUpdated: 1,
  });
  if (activity === 'running') {
    await reg.observe(turnStarted(chatId, undefined, 'd1'));
  }
}

async function cleanUp(ctx: TestCtx): Promise<void> {
  await ctx.built.app.close();
  rmSync(ctx.dir, { recursive: true, force: true });
}

describe('TaskStore', () => {
  it('creates, renames, moves, assigns and completes, persisting each change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-tasks-store-'));
    try {
      const store = new TaskStore({ dataDir: dir, nowMs: () => 1000 });
      store.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
      store.apply({ kind: 'area.create', id: 'a2', name: 'Work' });
      store.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: ' Veg patch ' });
      store.apply({ kind: 'task.create', id: 't2', areaId: 'a1', name: 'Boiler' });
      store.apply({ kind: 'chat.assign', chatId: 'c1', taskId: 't1' });
      store.apply({ kind: 'chat.assign', chatId: 'c2', taskId: 't1' });
      // A chat is in one task at a time: assigning again moves it.
      store.apply({ kind: 'chat.assign', chatId: 'c2', taskId: 't2' });
      store.apply({ kind: 'task.rename', id: 't2', name: 'Boiler service' });
      store.apply({ kind: 'task.move', id: 't1', areaId: 'a2' });
      expect(store.state()).toEqual({
        type: 'tasks.state',
        areas: [
          { id: 'a1', name: 'Home' },
          { id: 'a2', name: 'Work' },
        ],
        tasks: [
          { id: 't2', areaId: 'a1', name: 'Boiler service', chatIds: ['c2'] },
          { id: 't1', areaId: 'a2', name: 'Veg patch', chatIds: ['c1'] },
        ],
      });
      expect(store.taskOf('c2')).toBe('t2');

      const { archive } = store.apply({ kind: 'task.complete', id: 't1' });
      expect(archive).toEqual(['c1']);
      expect(store.state().tasks.map((t) => t.id)).toEqual(['t2']);
      expect(store.taskOf('c1')).toBeNull();

      // Survives a restart, done task kept on disk but not listed.
      const again = new TaskStore({ dataDir: dir });
      expect(again.state()).toEqual(store.state());
      const onDisk = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')) as {
        tasks: Array<{ id: string; doneAt?: number }>;
      };
      expect(onDisk.tasks.find((t) => t.id === 't1')?.doneAt).toBe(1000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('take out of task, delete task and delete area leave the chats unsorted', () => {
    const store = new TaskStore({});
    store.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
    store.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: 'One' });
    store.apply({ kind: 'task.create', id: 't2', areaId: 'a1', name: 'Two' });
    store.apply({ kind: 'chat.assign', chatId: 'c1', taskId: 't1' });
    store.apply({ kind: 'chat.assign', chatId: 'c2', taskId: 't2' });
    store.apply({ kind: 'chat.assign', chatId: 'c1', taskId: null });
    expect(store.taskOf('c1')).toBeNull();
    const del = store.apply({ kind: 'task.delete', id: 't2' });
    expect(del.archive).toEqual([]);
    expect(store.taskOf('c2')).toBeNull();
    store.apply({ kind: 'area.delete', id: 'a1' });
    expect(store.state()).toEqual({ type: 'tasks.state', areas: [], tasks: [] });
  });

  it('refuses ops on things that do not exist, and changes nothing', () => {
    const store = new TaskStore({});
    store.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
    const before = store.state();
    expect(() => store.apply({ kind: 'task.create', id: 't1', areaId: 'nope', name: 'x' })).toThrow(
      TaskOpError,
    );
    expect(() => store.apply({ kind: 'chat.assign', chatId: 'c1', taskId: 'nope' })).toThrow(
      TaskOpError,
    );
    expect(() => store.apply({ kind: 'area.create', id: 'a1', name: 'Again' })).toThrow(
      TaskOpError,
    );
    expect(store.state()).toEqual(before);
  });

  it('places tasks within and across areas, and areas among themselves', () => {
    const store = new TaskStore({});
    store.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
    store.apply({ kind: 'area.create', id: 'a2', name: 'Work' });
    store.apply({ kind: 'area.create', id: 'a3', name: 'Patch' });
    store.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: 'One' });
    store.apply({ kind: 'task.create', id: 't2', areaId: 'a1', name: 'Two' });
    store.apply({ kind: 'task.create', id: 't3', areaId: 'a2', name: 'Three' });
    store.apply({ kind: 'chat.assign', chatId: 'c1', taskId: 't3' });
    const order = (): string[] => store.state().tasks.map((t) => `${t.areaId}:${t.id}`);

    store.apply({ kind: 'task.place', id: 't2', areaId: 'a1', beforeId: 't1' });
    expect(order()).toEqual(['a1:t2', 'a1:t1', 'a2:t3']);
    // Into another area, before one of its tasks; its chats go with it.
    store.apply({ kind: 'task.place', id: 't3', areaId: 'a1', beforeId: 't1' });
    expect(order()).toEqual(['a1:t2', 'a1:t3', 'a1:t1']);
    expect(store.taskOf('c1')).toBe('t3');
    // Last in an area.
    store.apply({ kind: 'task.place', id: 't2', areaId: 'a2', beforeId: null });
    expect(order()).toEqual(['a1:t3', 'a1:t1', 'a2:t2']);

    store.apply({ kind: 'area.place', id: 'a3', beforeId: 'a1' });
    expect(store.state().areas.map((a) => a.id)).toEqual(['a3', 'a1', 'a2']);
    store.apply({ kind: 'area.place', id: 'a3', beforeId: null });
    expect(store.state().areas.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);

    const before = store.state();
    // beforeId must be a task in the target area, and things must exist.
    expect(() =>
      store.apply({ kind: 'task.place', id: 't1', areaId: 'a2', beforeId: 't3' }),
    ).toThrow(TaskOpError);
    expect(() =>
      store.apply({ kind: 'task.place', id: 't1', areaId: 'a1', beforeId: 'nope' }),
    ).toThrow(TaskOpError);
    expect(() => store.apply({ kind: 'area.place', id: 'a1', beforeId: 'nope' })).toThrow(
      TaskOpError,
    );
    expect(store.state()).toEqual(before);
  });

  it('completing a task already ticked off elsewhere, or gone, is a quiet no-op', () => {
    const store = new TaskStore({});
    store.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
    store.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: 'Veg' });
    store.apply({ kind: 'chat.assign', chatId: 'c1', taskId: 't1' });
    expect(store.apply({ kind: 'task.complete', id: 't1' }).archive).toEqual(['c1']);
    expect(store.apply({ kind: 'task.complete', id: 't1' }).archive).toEqual([]);
    expect(store.apply({ kind: 'task.complete', id: 'nope' }).archive).toEqual([]);
  });

  it('a write that fails leaves memory as it is on disk, and nothing is broadcast', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-tasks-'));
    try {
      const store = new TaskStore({ dataDir: dir });
      store.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
      let changes = 0;
      store.onChange(() => changes++);
      // A directory where the temp file goes makes the write fail.
      mkdirSync(join(dir, 'tasks.json.tmp'));
      expect(() => store.apply({ kind: 'area.rename', id: 'a1', name: 'House' })).toThrow();
      expect(store.state().areas).toEqual([{ id: 'a1', name: 'Home' }]);
      expect(changes).toBe(0);
      rmSync(join(dir, 'tasks.json.tmp'), { recursive: true });
      store.apply({ kind: 'area.create', id: 'a2', name: 'Work' });
      const onDisk = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8'));
      expect(onDisk.areas).toEqual([
        { id: 'a1', name: 'Home' },
        { id: 'a2', name: 'Work' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an unreadable file is set aside and reported, never read as an empty list', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-tasks-corrupt-'));
    try {
      writeFileSync(join(dir, 'tasks.json'), '{ not json');
      const store = new TaskStore({ dataDir: dir, nowMs: () => 42 });
      const state = store.state();
      expect(state.loadError).toMatch(/could not be read/);
      expect(existsSync(join(dir, 'tasks.json.corrupt-42'))).toBe(true);
      expect(readdirSync(dir)).not.toContain('tasks.json');
      // Writes are refused rather than overwriting what the user had.
      expect(() => store.apply({ kind: 'area.create', id: 'a1', name: 'Home' })).toThrow(
        TaskOpError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('tasks — surface → server → every surface', () => {
  it('an op reaches every surface, and a late joiner gets the list on connect', async () => {
    const ctx = await setUp();
    try {
      const a = await ctx.clientFor('srf-a');
      const b = await ctx.clientFor('srf-b');
      try {
        const onB = b.waitFor('tasks.state', (e) => e.areas.length === 1);
        a.send({ type: 'tasks.op', op: { kind: 'area.create', id: 'a1', name: 'Home' } });
        expect(await onB).toEqual({
          type: 'tasks.state',
          areas: [{ id: 'a1', name: 'Home' }],
          tasks: [],
        });

        const jwtC = await mintSurfaceCredential({
          userPrivateKey: ctx.user.privateKey,
          surfaceId: 'srf-c',
          surfaceKind: 'mobile',
          label: 'srf-c',
        });
        const c = new WireTestClient({ url: ctx.url, auth: jwtC });
        const first = c.waitFor('tasks.state');
        await c.connect();
        try {
          expect((await first).areas).toEqual([{ id: 'a1', name: 'Home' }]);
        } finally {
          await c.close();
        }
      } finally {
        await a.close();
        await b.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });

  it('a tasks.place frame reorders and every surface gets the new order', async () => {
    const ctx = await setUp();
    try {
      ctx.built.tasks.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
      ctx.built.tasks.apply({ kind: 'area.create', id: 'a2', name: 'Work' });
      const a = await ctx.clientFor('srf-a');
      const b = await ctx.clientFor('srf-b');
      try {
        const onB = b.waitFor('tasks.state', (e) => e.areas[0]?.id === 'a2');
        a.send({ type: 'tasks.place', op: { kind: 'area.place', id: 'a2', beforeId: 'a1' } });
        expect((await onB).areas.map((x) => x.id)).toEqual(['a2', 'a1']);
      } finally {
        await a.close();
        await b.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });

  it('a rejected op answers the sender with an error and changes nothing', async () => {
    const ctx = await setUp();
    try {
      const a = await ctx.clientFor('srf-a');
      try {
        const err = a.waitFor('chat.error', (e) => e.chatId === 'pending-spawn');
        a.send({ type: 'tasks.op', op: { kind: 'task.rename', id: 'missing', name: 'x' } });
        expect(await err).toMatchObject({ error: { code: 'invalid_frame' } });
        expect(ctx.built.tasks.state().tasks).toEqual([]);
      } finally {
        await a.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });

  it('a spawn naming a task files the chat under it and the host never sees taskId', async () => {
    const ctx = await setUp();
    try {
      ctx.built.tasks.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
      ctx.built.tasks.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: 'Veg patch' });
      const a = await ctx.clientFor('srf-a');
      try {
        const filed = a.waitFor('tasks.state', (e) => (e.tasks[0]?.chatIds.length ?? 0) === 1);
        a.send({
          type: 'chat.spawn_request',
          hostId: 'd1',
          folder: '/home/x/proj',
          prompt: 'hi',
          taskId: 't1',
        });
        const state = await filed;
        const chatId = state.tasks[0]!.chatIds[0]!;
        const spawn = ctx.hostLink.sent.find((s) => s.event.type === 'chat.spawn_request');
        expect(spawn?.event).toMatchObject({ type: 'chat.spawn_request', chatId });
        expect(spawn?.event).not.toHaveProperty('taskId');
      } finally {
        await a.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });

  it('ticking a task off archives each of its chats through the host and drops it from the list', async () => {
    const ctx = await setUp();
    try {
      ctx.built.tasks.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
      ctx.built.tasks.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: 'Veg patch' });
      await seedChat(ctx, 'c1', 'active');
      await seedChat(ctx, 'c2', 'active');
      ctx.built.tasks.apply({ kind: 'chat.assign', chatId: 'c1', taskId: 't1' });
      ctx.built.tasks.apply({ kind: 'chat.assign', chatId: 'c2', taskId: 't1' });
      const a = await ctx.clientFor('srf-a');
      try {
        const gone = a.waitFor('tasks.state', (e) => e.tasks.length === 0);
        a.send({ type: 'tasks.op', op: { kind: 'task.complete', id: 't1' } });
        await gone;
        const archived = (): WireEvent[] =>
          ctx.hostLink.sent
            .filter((s) => s.event.type === 'chat.archive_request')
            .map((s) => s.event);
        await vi.waitFor(() => expect(archived()).toHaveLength(2));
        expect(archived()).toEqual([
          { type: 'chat.archive_request', chatId: 'c1', archived: true },
          { type: 'chat.archive_request', chatId: 'c2', archived: true },
        ]);
      } finally {
        await a.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });

  it('ticking off archives only active chats: deleted, archived and unknown ones are left alone, a running one is stopped first', async () => {
    const ctx = await setUp();
    try {
      ctx.built.tasks.apply({ kind: 'area.create', id: 'a1', name: 'Home' });
      ctx.built.tasks.apply({ kind: 'task.create', id: 't1', areaId: 'a1', name: 'Veg patch' });
      await seedChat(ctx, 'live', 'active');
      await seedChat(ctx, 'busy', 'active', 'running');
      await seedChat(ctx, 'binned', 'deleted');
      await seedChat(ctx, 'old', 'archived');
      for (const chatId of ['live', 'busy', 'binned', 'old', 'ghost']) {
        ctx.built.tasks.apply({ kind: 'chat.assign', chatId, taskId: 't1' });
      }
      const a = await ctx.clientFor('srf-a');
      try {
        const gone = a.waitFor('tasks.state', (e) => e.tasks.length === 0);
        a.send({ type: 'tasks.op', op: { kind: 'task.complete', id: 't1' } });
        await gone;
        const sent = (): WireEvent[] =>
          ctx.hostLink.sent
            .map((s) => s.event)
            .filter((e) => e.type === 'chat.archive_request' || e.type === 'chat.stop_request');
        await vi.waitFor(() => expect(sent()).toHaveLength(3));
        expect(sent()).toEqual([
          { type: 'chat.archive_request', chatId: 'live', archived: true },
          { type: 'chat.stop_request', chatId: 'busy' },
          { type: 'chat.archive_request', chatId: 'busy', archived: true },
        ]);
      } finally {
        await a.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });

  it('a spawn naming a task that has gone still starts the chat, Unsorted, and says so', async () => {
    const ctx = await setUp();
    try {
      const a = await ctx.clientFor('srf-a');
      try {
        const err = a.waitFor('chat.error', (e) => e.chatId === 'pending-spawn');
        a.send({
          type: 'chat.spawn_request',
          hostId: 'd1',
          folder: '/home/x/proj',
          prompt: 'hi',
          taskId: 'gone',
        });
        await err;
        const spawn = ctx.hostLink.sent.find((s) => s.event.type === 'chat.spawn_request');
        expect(spawn?.event).toMatchObject({ type: 'chat.spawn_request', prompt: 'hi' });
        expect(spawn?.event).not.toHaveProperty('taskId');
      } finally {
        await a.close();
      }
    } finally {
      await cleanUp(ctx);
    }
  });
});
