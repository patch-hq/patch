import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_MOVE_CHUNK_BYTES, type ServerMoveManifestEntry } from '@patch/wire';
import { buildManifest } from '@patch/wire/server-move-files';
import type { ServerCall } from '../src/server-move/call.js';
import { CopyMismatch, pullData } from '../src/server-move/pull.js';

/** A frozen folder held in memory: what the old server would answer, and how often it was asked. */
class FakeSource {
  readonly files = new Map<string, Buffer>();
  readonly chunkRequests: string[] = [];
  corrupt: ((path: string, offset: number) => boolean) | null = null;
  failAfterChunks: number | null = null;

  add(path: string, body: Buffer | string): void {
    this.files.set(path, Buffer.from(body));
  }

  entries(): ServerMoveManifestEntry[] {
    return [...this.files.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, body]) => ({
        path,
        size: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
        mode: 0o640,
      }));
  }

  readonly call: ServerCall = async (path) => {
    const url = new URL(path, 'http://x');
    if (url.pathname.endsWith('/manifest')) {
      const after = Number(url.searchParams.get('after'));
      const limit = Number(url.searchParams.get('limit'));
      const all = this.entries();
      const entries = all.slice(after, after + limit);
      const next = after + entries.length < all.length ? after + entries.length : null;
      return Response.json({ entries, next });
    }
    const file = url.searchParams.get('path') as string;
    const offset = Number(url.searchParams.get('offset'));
    const length = Number(url.searchParams.get('length'));
    this.chunkRequests.push(`${file}@${offset}`);
    if (this.failAfterChunks !== null && this.chunkRequests.length > this.failAfterChunks) {
      throw new Error('the link dropped');
    }
    const body = Buffer.from((this.files.get(file) as Buffer).subarray(offset, offset + length));
    if (this.corrupt?.(file, offset) && body.length > 0) body[0] = (body[0] as number) ^ 0xff;
    return new Response(body);
  };
}

let dir: string;
let partial: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-pull-'));
  partial = join(dir, 'data.partial');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pull = (src: FakeSource, extra: object = {}): Promise<void> =>
  pullData({ call: src.call, moveId: 'm', partialDir: partial, concurrency: 4, ...extra });

describe('pulling the frozen folder', () => {
  it('lands every file with its content and mode, and the copy hashes like the original', async () => {
    const src = new FakeSource();
    src.add('registry.json', '{"a":1}');
    src.add('accounts/x/chat.log', 'line\n'.repeat(5000));
    src.add('empty', '');
    await pull(src);
    expect(readFileSync(join(partial, 'registry.json'), 'utf8')).toBe('{"a":1}');
    expect(readFileSync(join(partial, 'empty'), 'utf8')).toBe('');
    const copy = await buildManifest(partial, {});
    expect(copy.entries.map((e) => [e.path, e.sha256, e.mode])).toEqual(
      src.entries().map((e) => [e.path, e.sha256, e.mode]),
    );
  });

  it('asks for a file in chunks under the relay cap', async () => {
    const src = new FakeSource();
    src.add('big', Buffer.alloc(SERVER_MOVE_CHUNK_BYTES * 3 + 10, 7));
    await pull(src);
    expect(src.chunkRequests).toEqual([
      'big@0',
      `big@${SERVER_MOVE_CHUNK_BYTES}`,
      `big@${SERVER_MOVE_CHUNK_BYTES * 2}`,
      `big@${SERVER_MOVE_CHUNK_BYTES * 3}`,
    ]);
  });

  it('carries empty folders', async () => {
    const src = new FakeSource();
    src.add('a', 'a');
    const call: ServerCall = async (path) => {
      const res = await src.call(path);
      if (!path.includes('/manifest')) return res;
      const page = (await res.json()) as { entries: ServerMoveManifestEntry[]; next: null };
      page.entries.push({ path: 'pads', size: 0, sha256: 'e'.repeat(64), mode: 0o755, dir: true });
      return Response.json(page);
    };
    await pull(src, { call });
    expect(existsSync(join(partial, 'pads'))).toBe(true);
  });

  it.each<[string, Partial<ServerMoveManifestEntry>]>([
    ['a path out of the copy', { path: '../outside' }],
    ['an absolute path', { path: '/tmp/patch-pull-outside' }],
    ['a folder out of the copy', { path: 'a/../../outside', dir: true }],
    ['a program that runs as its owner', { mode: 0o4755 }],
  ])('refuses %s, and fetches nothing', async (_what, named) => {
    const src = new FakeSource();
    const sha256 = createHash('sha256').digest('hex');
    const entry = { path: 'a', size: 0, sha256, mode: 0o600, ...named };
    const call: ServerCall = async (path) =>
      path.includes('/manifest') ? Response.json({ entries: [entry], next: null }) : src.call(path);
    await expect(pull(src, { call })).rejects.toThrow();
    expect(src.chunkRequests).toEqual([]);
    expect(readdirSync(dir)).toEqual(['data.partial']);
  });

  it('keeps the copy to its owner, as it holds every account', async () => {
    await pull(new FakeSource());
    expect(statSync(partial).mode & 0o777).toBe(0o700);
  });

  it('resumes after the link dropped: whole files are kept, and only the rest is asked for again', async () => {
    const src = new FakeSource();
    for (let i = 0; i < 40; i++) src.add(`f/${String(i).padStart(2, '0')}`, `content ${i}`);
    src.failAfterChunks = 15;
    await expect(pull(src, { concurrency: 1 })).rejects.toThrow('the link dropped');
    const kept = src.entries().filter((e) => existsSync(join(partial, e.path))).length;
    expect(kept).toBeGreaterThan(5);
    expect(kept).toBeLessThan(40);
    src.failAfterChunks = null;
    src.chunkRequests.length = 0;
    await pull(src);
    expect(src.chunkRequests.length).toBe(40 - kept);
    expect((await buildManifest(partial, {})).entries.map((e) => e.sha256)).toEqual(
      src.entries().map((e) => e.sha256),
    );
  });

  it('resumes a half-pulled file from its last whole chunk', async () => {
    const src = new FakeSource();
    const body = Buffer.alloc(SERVER_MOVE_CHUNK_BYTES * 4, 3);
    src.add('big', body);
    mkdirSync(partial, { recursive: true });
    // Two chunks and a torn half of the third are on disk from before.
    writeFileSync(join(partial, 'big.part'), body.subarray(0, SERVER_MOVE_CHUNK_BYTES * 2 + 100));
    await pull(src);
    expect(src.chunkRequests).toEqual([
      `big@${SERVER_MOVE_CHUNK_BYTES * 2}`,
      `big@${SERVER_MOVE_CHUNK_BYTES * 3}`,
    ]);
    expect(readFileSync(join(partial, 'big')).equals(body)).toBe(true);
  });

  it('replaces a file that is there but is not the original', async () => {
    const src = new FakeSource();
    src.add('f', 'right');
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, 'f'), 'wrong');
    await pull(src);
    expect(readFileSync(join(partial, 'f'), 'utf8')).toBe('right');
  });

  it('asks again for a file whose bytes came back wrong once, and takes it when they come right', async () => {
    const src = new FakeSource();
    src.add('f', 'content');
    let first = true;
    src.corrupt = () => {
      const bad = first;
      first = false;
      return bad;
    };
    await pull(src);
    expect(readFileSync(join(partial, 'f'), 'utf8')).toBe('content');
    expect(src.chunkRequests).toHaveLength(2);
  });

  it('refuses a file that comes back wrong twice, and leaves nothing under its name', async () => {
    const src = new FakeSource();
    src.add('f', 'content');
    src.corrupt = () => true;
    await expect(pull(src)).rejects.toBeInstanceOf(CopyMismatch);
    expect(existsSync(join(partial, 'f'))).toBe(false);
    expect(existsSync(join(partial, 'f.part'))).toBe(false);
  });

  it('refuses a server that answers a different length than asked', async () => {
    const src = new FakeSource();
    src.add('f', 'content');
    const call: ServerCall = async (path) =>
      path.includes('/file') ? new Response('short') : src.call(path);
    await expect(pull(src, { call })).rejects.toThrow(/asked for 7 bytes/);
  });

  it('leaves no unhandled rejection when chunks behind the awaited one fail first', async () => {
    const src = new FakeSource();
    src.add('big.bin', Buffer.alloc(SERVER_MOVE_CHUNK_BYTES * 4, 7));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown): number => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const call: ServerCall = async (path, init) => {
        const url = new URL(path, 'http://x');
        if (url.pathname.endsWith('/file')) {
          if (url.searchParams.get('offset') === '0') {
            await held;
            throw new Error('the move was cancelled');
          }
          return new Response('no', { status: 500 });
        }
        return src.call(path, init);
      };
      const done = pullData({ call, moveId: 'm', partialDir: partial, concurrency: 1 });
      const outcome = expect(done).rejects.toThrow('the move was cancelled');
      await new Promise((r) => setTimeout(r, 50));
      release();
      await outcome;
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('stops on the first failure without leaving workers running', async () => {
    const src = new FakeSource();
    for (let i = 0; i < 200; i++) src.add(`f${i}`, `c${i}`);
    src.failAfterChunks = 3;
    await expect(pull(src, { concurrency: 8 })).rejects.toThrow('the link dropped');
    const asked = src.chunkRequests.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(src.chunkRequests.length).toBe(asked);
  });

  it('copies a thousand files and a large one with the memory of a page of the manifest', async () => {
    const src = new FakeSource();
    for (let i = 0; i < 1200; i++) src.add(`d${i % 50}/f${i}`, `file ${i}`);
    src.add('large', Buffer.alloc(SERVER_MOVE_CHUNK_BYTES * 60, 1));
    await pull(src, { concurrency: 6 });
    expect(src.chunkRequests.length).toBe(1200 + 60);
    expect(readFileSync(join(partial, 'd7', 'f1157'), 'utf8')).toBe('file 1157');
  }, 120_000);
});
