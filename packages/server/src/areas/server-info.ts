import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { BackupStatus, ServerInfo } from '@patch/wire';
import { machineName } from '@patch/wire/machine-name';
import { authed } from '../http/authed.js';
import { VERSION } from '../version.js';
import type { CoreArea } from './core.js';

const SIZE_TTL_MS = 60_000;
const STAT_BATCH = 64;

/** Bytes under `root`, read without blocking the event loop; a file removed mid-walk is skipped. */
export async function directoryBytes(root: string): Promise<number> {
  let bytes = 0;
  const pending = [root];
  const gone = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    const entries = await readdir(dir, { withFileTypes: true }).catch((e: unknown) => {
      if (gone(e)) return [];
      throw e;
    });
    const files: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(join(dir, entry.name));
      else files.push(join(dir, entry.name));
    }
    for (let i = 0; i < files.length; i += STAT_BATCH) {
      const sizes = await Promise.all(
        files.slice(i, i + STAT_BATCH).map((f) =>
          lstat(f).then(
            (s) => s.size,
            (e: unknown) => {
              if (gone(e)) return 0;
              throw e;
            },
          ),
        ),
      );
      for (const size of sizes) bytes += size;
    }
  }
  return bytes;
}

/** One measurement shared by every request inside the window; a failed one is not kept. */
export function cachedBytes(
  measure: () => Promise<number>,
  ttlMs: number = SIZE_TTL_MS,
  now: () => number = Date.now,
): () => Promise<number> {
  let held: { at: number; bytes: Promise<number> } | null = null;
  return () => {
    if (held === null || now() - held.at >= ttlMs) {
      const bytes = measure();
      const entry = { at: now(), bytes };
      held = entry;
      bytes.catch(() => {
        if (held === entry) held = null;
      });
    }
    return held.bytes;
  };
}

/** What this server is and where it keeps its data (spec/03 § Server info). */
export function buildServerInfoArea(
  app: FastifyInstance,
  core: CoreArea,
  backup?: () => BackupStatus,
): void {
  const { log, registry, serverDir } = core;
  const machine = machineName();
  const dataBytes = cachedBytes(() => directoryBytes(serverDir));
  app.get(
    '/api/server',
    authed(registry, async (_req, reply) => {
      const info: ServerInfo = {
        version: VERSION,
        machine,
        dataDir: serverDir,
        ...(backup ? { backup: backup() } : {}),
      };
      try {
        info.dataBytes = await dataBytes();
      } catch (err) {
        log.warn({ err, dataDir: serverDir }, 'could not measure the data folder');
      }
      return reply.code(200).send(info);
    }),
  );
}
