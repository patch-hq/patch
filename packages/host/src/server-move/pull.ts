// The copy: the target pulls the frozen data folder over the host link, file by
// file, into `data.partial`. Each file lands in a `.part` beside its place,
// is checked against its sha256 and only then renamed in, so a file that exists
// is a file that was verified. A move cut off at any point resumes from what is
// there: whole files are kept, a half file carries on from its last whole chunk.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, open, rename, rm, stat, truncate } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  SERVER_MOVE_CHUNK_BYTES,
  SERVER_MOVE_MANIFEST_PAGE,
  ServerMoveManifestPage,
  type ServerMoveManifestEntry,
} from '@patch/wire';
import { privateDir } from '@patch/wire/private-dir';
import { sha256File } from '@patch/wire/server-move-files';
import type { ServerCall } from './call.js';

export class CopyMismatch extends Error {
  constructor(path: string) {
    super(`${path} arrived different from the original twice: the copy cannot be trusted`);
    this.name = 'CopyMismatch';
  }
}

export interface PullOptions {
  call: ServerCall;
  moveId: string;
  /** Where the copy is built: beside the final data folder, never inside it. */
  partialDir: string;
  /** Files in flight at once. */
  concurrency?: number;
  /** Chunks of one file requested ahead of the one being written. */
  readAhead?: number;
  onProgress?: (done: { files: number; bytes: number }) => void;
}

async function haveWhole(path: string, e: ServerMoveManifestEntry): Promise<boolean> {
  const st = await stat(path).catch(() => null);
  if (!st?.isFile() || st.size !== e.size) return false;
  return (await sha256File(path)) === e.sha256;
}

async function fetchChunk(
  o: PullOptions,
  path: string,
  offset: number,
  length: number,
): Promise<Buffer> {
  const q = new URLSearchParams({
    moveId: o.moveId,
    path,
    offset: String(offset),
    length: String(length),
  });
  const res = await o.call(`/api/server-move/file?${q}`);
  if (!res.ok) throw new Error(`the server refused ${path} at ${offset}: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length !== length) {
    throw new Error(`${path}: asked for ${length} bytes at ${offset}, got ${body.length}`);
  }
  return body;
}

/** One file: resume its `.part`, pull the rest with a few chunks in flight, check, rename in. */
async function pullFile(o: PullOptions, e: ServerMoveManifestEntry, attempt = 1): Promise<void> {
  const final = join(o.partialDir, e.path);
  await mkdir(dirname(final), { recursive: true });
  if (await haveWhole(final, e)) return;
  await rm(final, { force: true });
  const part = `${final}.part`;
  const have = await stat(part).then(
    (s) => s.size,
    () => 0,
  );
  let offset = Math.min(
    e.size,
    Math.floor(have / SERVER_MOVE_CHUNK_BYTES) * SERVER_MOVE_CHUNK_BYTES,
  );
  await truncate(part, offset).catch(() => undefined);
  // The hash runs alongside the writes: what was just written is not read back to be checked.
  const hash = createHash('sha256');
  if (offset > 0) {
    for await (const chunk of createReadStream(part, { end: offset - 1 }))
      hash.update(chunk as Buffer);
  }
  const fh = await open(part, offset > 0 ? 'r+' : 'w', 0o600);
  const inflight: Array<Promise<Buffer>> = [];
  try {
    const ahead = o.readAhead ?? 4;
    let next = offset;
    const fill = (): void => {
      while (inflight.length < ahead && next < e.size) {
        const length = Math.min(SERVER_MOVE_CHUNK_BYTES, e.size - next);
        const chunk = fetchChunk(o, e.path, next, length);
        // A chunk behind the one being awaited can fail first; the failure is reported when its turn
        // comes (or by the one that failed ahead of it), so this branch only keeps it from going unhandled.
        chunk.catch(() => undefined);
        inflight.push(chunk);
        next += length;
      }
    };
    fill();
    while (inflight.length > 0) {
      const chunk = await (inflight.shift() as Promise<Buffer>);
      await fh.write(chunk, 0, chunk.length, offset);
      hash.update(chunk);
      offset += chunk.length;
      fill();
    }
    await fh.sync();
  } finally {
    // Chunks still on their way are not wanted once one has failed. Wait for them to land so none
    // outlives this call, then close; the failure that stopped the file is the one that is reported.
    await Promise.allSettled(inflight);
    await fh.close();
  }
  if (hash.digest('hex') !== e.sha256) {
    await rm(part, { force: true });
    if (attempt >= 2) throw new CopyMismatch(e.path);
    return pullFile(o, e, attempt + 1);
  }
  await chmod(part, e.mode);
  await rename(part, final);
}

/** Bring every file of the frozen folder into `partialDir`, paging the manifest so a huge folder costs a page of memory. */
export async function pullData(o: PullOptions): Promise<void> {
  privateDir(o.partialDir);
  const workers = o.concurrency ?? 6;
  const done = { files: 0, bytes: 0 };
  const queue: ServerMoveManifestEntry[] = [];
  let paging = true;
  let failure: unknown;
  const wake: Array<() => void> = [];
  const poke = (): void => wake.splice(0).forEach((w) => w());

  const producer = (async () => {
    let after = 0;
    try {
      for (;;) {
        const q = new URLSearchParams({
          moveId: o.moveId,
          after: String(after),
          limit: String(SERVER_MOVE_MANIFEST_PAGE),
        });
        const res = await o.call(`/api/server-move/manifest?${q}`);
        if (!res.ok) throw new Error(`the server refused the manifest: HTTP ${res.status}`);
        const page = ServerMoveManifestPage.parse(await res.json());
        for (const e of page.entries) {
          if (failure !== undefined) return;
          if (e.dir) {
            await mkdir(join(o.partialDir, e.path), { recursive: true, mode: e.mode });
            continue;
          }
          while (queue.length >= workers * 4 && failure === undefined) {
            await new Promise<void>((r) => wake.push(r));
          }
          queue.push(e);
          poke();
        }
        if (page.next === null) break;
        after = page.next;
      }
    } catch (err) {
      failure ??= err;
    } finally {
      paging = false;
      poke();
    }
  })();

  const consumer = async (): Promise<void> => {
    for (;;) {
      if (failure !== undefined) return;
      const e = queue.shift();
      if (!e) {
        if (!paging) return;
        await new Promise<void>((r) => wake.push(r));
        continue;
      }
      poke();
      try {
        await pullFile(o, e);
        done.files += 1;
        done.bytes += e.size;
        o.onProgress?.({ ...done });
      } catch (err) {
        failure ??= err;
        poke();
        return;
      }
    }
  };
  await Promise.all([producer, ...Array.from({ length: workers }, consumer)]);
  if (failure !== undefined) throw failure;
}
