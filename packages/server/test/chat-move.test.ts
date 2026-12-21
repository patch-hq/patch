// A chat that keeps its id moves between hosts (spec/04 § Moving to another host): real server, real host
// links, and hosts that do what `chat.moved` says. Covers the moves the one-writer guard and the inbox make safe:
// a host that wakes late, a host that is away, a message held for the old host, and a chat that goes back.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import pino from 'pino';
import { generateUserKeypair, mintDaemonKey, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { createServerLink, type ServerLink } from '../../host/src/serverLink.js';
import { Outbox } from '../../host/src/outbox.js';
import { InboxCursor } from '../../host/src/inboxCursor.js';

const silent = pino({ level: 'silent' });
const CHAT = 'thread_manager';

async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor: timed out');
}

const say = (seq: number, who = ''): WireEvent =>
  ({
    type: 'chat.message',
    chatId: CHAT,
    role: 'assistant',
    content: `m${seq}${who}`,
    seq,
  }) as WireEvent;

interface Host {
  id: string;
  link: ServerLink;
  /** What the server told it, in order. */
  frames: WireEvent[];
  /** Says what a host that took `chat.moved` for itself does: announces the chat and numbers from there. */
  nextSeq: number | null;
  start(): void;
  stop(): Promise<void>;
  say(content: string): void;
}

describe('moving a chat between hosts', () => {
  let dataDir: string;
  let homes: string[];
  let built: BuiltApp;
  let surface: string;
  let keys: Record<string, string>;
  let hosts: Host[];

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'move-data-'));
    homes = [];
    hosts = [];
    const kp = generateUserKeypair();
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: kp });
    keys = {};
    for (const id of ['A', 'B']) {
      registry.setDaemonKey({ hostId: id, publicKey: kp.publicKey, issuedAt: 1 });
      keys[id] = await mintDaemonKey({ userPrivateKey: kp.privateKey, hostId: id, label: id });
    }
    registry.upsertSurface({ surfaceId: 'srf', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    surface = await mintSurfaceCredential({
      userPrivateKey: kp.privateKey,
      surfaceId: 'srf',
      surfaceKind: 'web',
      label: 'web',
    });
    built = await buildAll({
      registry,
      logger: false,
      hostAway: { graceMs: 0 },
      pushBackend: { send: async () => ({ ok: true as const }) } as never,
    });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    await Promise.all(hosts.map((h) => h.stop()));
    await built.app.close();
    rmSync(dataDir, { recursive: true, force: true });
    for (const h of homes) rmSync(h, { recursive: true, force: true });
  });

  function makeHost(id: string): Host {
    const home = mkdtempSync(join(tmpdir(), `move-${id}-`));
    homes.push(home);
    const outbox = new Outbox({ path: join(home, 'outbox.jsonl'), logger: silent });
    const url = `ws://127.0.0.1:${(built.app.server.address() as AddressInfo).port}/ws`;
    const host: Host = {
      id,
      frames: [],
      nextSeq: null,
      link: undefined as never,
      start: () => host.link.start(),
      stop: () => host.link.close(),
      say: (content) => {
        const seq = host.nextSeq!;
        host.nextSeq = seq + 1;
        host.link.send({ ...say(seq), content } as WireEvent);
      },
    };
    host.link = createServerLink({
      url,
      daemonKey: keys[id]!,
      clientVersion: '0.0.0-test',
      logger: silent,
      outbox,
      inbox: new InboxCursor(join(home, 'inbox.json')),
      backoffSchedule: [20],
      onFrame: (event, send) => {
        host.frames.push(event);
        if (event.type === 'chat.moved' && event.chatId === CHAT) {
          if (event.toHostId === id) {
            host.nextSeq = event.nextSeq;
            send({ type: 'chat.spawned', hostId: id, chatId: CHAT, folder: event.folder ?? '/m' });
          } else {
            host.nextSeq = null;
          }
        }
      },
    });
    hosts.push(host);
    return host;
  }

  const recorded = async (): Promise<string[]> =>
    (await built.store.records.page(CHAT, { limit: 100 })).entries.map(
      (e) => (e as { content: string }).content,
    );
  const rowHost = async (): Promise<string | undefined> =>
    (await built.chatState.open(CHAT))?.hostId;
  const api = (method: 'POST' | 'GET', url: string, payload?: object) =>
    built.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${surface}` },
      ...(payload ? { payload } : {}),
    });
  const moveTo = (hostId: string, folder: string, prompt?: string) =>
    api('POST', '/api/chats', {
      hostId,
      folder,
      continuedFrom: CHAT,
      ...(prompt ? { prompt } : {}),
    });
  const types = (h: Host): string[] =>
    h.frames.map((f) => f.type).filter((t) => t.startsWith('chat.'));

  /** The Manager has run on A for three entries. */
  async function startOnA(): Promise<Host> {
    const a = makeHost('A');
    a.start();
    await waitFor(() => a.link.isOnline());
    a.link.send({ type: 'chat.spawned', hostId: 'A', chatId: CHAT, folder: '/a' });
    a.nextSeq = 0;
    for (const w of ['a0', 'a1', 'a2']) a.say(w);
    await waitFor(async () => (await recorded()).length === 3);
    return a;
  }

  it('numbers on from the record, and a stale old host is refused and told on the bell, not in the chat', async () => {
    const a = await startOnA();
    const b = makeHost('B');
    b.start();
    await waitFor(() => b.link.isOnline());

    expect((await moveTo('B', '/b', 'carry on')).statusCode).toBe(202);
    expect(await rowHost()).toBe('B');
    await waitFor(() => types(b).includes('chat.input'));
    expect(
      b.frames.filter((f) => f.type === 'chat.moved' || f.type === 'chat.input'),
    ).toMatchObject([
      { type: 'chat.moved', toHostId: 'B', nextSeq: 3, folder: '/b' },
      { type: 'chat.input', message: 'carry on' },
    ]);
    await waitFor(() => a.frames.some((f) => f.type === 'chat.moved'));

    // A still has a runner that finishes a turn: refused, and said once on the bell.
    a.nextSeq = 3;
    a.say('stale1');
    a.say('stale2');
    await waitFor(() => a.link.isOnline());
    b.say('b3');
    b.say('b4');
    await waitFor(async () => (await recorded()).length === 5);
    expect(await recorded()).toEqual(['a0', 'a1', 'a2', 'b3', 'b4']);
    const bell = (await api('GET', '/api/notifications')).json();
    const said = JSON.stringify(bell);
    expect(said.match(/set aside/g)).toHaveLength(1);
    expect(a.frames.some((f) => f.type === 'chat.error')).toBe(false);
    expect(
      (await built.store.records.page(CHAT, { limit: 100 })).entries.some(
        (e) => e.type === 'chat.error',
      ),
    ).toBe(false);
  });

  it('a new host that is away takes the move when it returns, and the old host holds nothing for the chat', async () => {
    const a = await startOnA();
    // A message from a person that A never applied.
    await a.stop();
    await waitFor(() => !built.hostLink.isOnline('A'));
    const input = (localId: string, message: string): WireEvent =>
      ({ type: 'chat.input', chatId: CHAT, message, localId }) as WireEvent;
    built.hostLink.sendTo('A', 'srf', input('L1', 'owed'), { direct: true });

    expect((await moveTo('B', '/b', 'draft')).statusCode).toBe(202);
    expect(await rowHost()).toBe('B');

    const b = makeHost('B');
    b.start();
    await waitFor(() => b.frames.filter((f) => f.type === 'chat.input').length === 2);
    const told = b.frames
      .filter((f) => f.type === 'chat.moved' || f.type === 'chat.input')
      .map((f) => (f as { message?: string }).message ?? f.type);
    expect(told[0]).toBe('chat.moved');
    expect(told.slice(1).sort()).toEqual(['draft', 'owed']);

    // The old host wakes: it is told to leave and is not handed the held message.
    const a2 = makeHost('A');
    a2.start();
    await waitFor(() => a2.frames.some((f) => f.type === 'chat.moved'));
    await waitFor(() => built.hostLink.isOnline('A'));
    await new Promise((r) => setTimeout(r, 100));
    expect(a2.frames.some((f) => f.type === 'chat.input')).toBe(false);
  });

  it('goes A to B and back to A with the numbering contiguous', async () => {
    const a = await startOnA();
    const b = makeHost('B');
    b.start();
    await waitFor(() => b.link.isOnline());
    await moveTo('B', '/b');
    await waitFor(() => b.nextSeq === 3);
    b.say('b3');
    await waitFor(async () => (await recorded()).length === 4);

    await moveTo('A', '/a');
    await waitFor(() => a.frames.filter((f) => f.type === 'chat.moved').length === 2);
    expect(a.nextSeq).toBe(4);
    a.say('a4');
    await waitFor(async () => (await recorded()).length === 5);
    expect(await recorded()).toEqual(['a0', 'a1', 'a2', 'b3', 'a4']);
    expect(await rowHost()).toBe('A');
  });
});
