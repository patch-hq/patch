// The server listens before it migrates: while the account moves onto the database the port answers
// /api/healthz with the migration's progress and everything else with 503, then serves normally.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from '../src/start.js';
import { BootGate } from '../src/boot-gate.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-boot-gate-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const config = (over: object = {}) => ({
  port: 0,
  host: '127.0.0.1',
  internalToken: 'x'.repeat(32),
  dataDir: dir,
  ...over,
});

/** An account folder with an old store to move: many small chats, so the import has real work to do. */
function leaveOldStore(chats: number): void {
  const logs = join(dir, 'chat-logs');
  mkdirSync(logs, { recursive: true });
  for (let c = 0; c < chats; c++) {
    const lines = Array.from({ length: 20 }, (_, seq) =>
      JSON.stringify({
        type: 'chat.message',
        chatId: `c${c}`,
        role: seq % 2 ? 'assistant' : 'user',
        content: `message ${seq} of c${c}`,
        seq,
        createdAt: 1000 + seq,
      }),
    );
    writeFileSync(join(logs, `c${c}.jsonl`), lines.join('\n') + '\n');
  }
}

describe('BootGate', () => {
  it('answers healthz with progress and 503 to everything else until handed over', async () => {
    const gate = new BootGate();
    await new Promise<void>((r) => gate.server.listen(0, '127.0.0.1', r));
    const { port } = gate.server.address() as { port: number };
    const get = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: res.status, body: (await res.json()) as Record<string, any>, res };
    };
    try {
      gate.setProgress({
        phase: 'importing',
        chatsDone: 3,
        chatsTotal: 10,
        bytesDone: 30,
        bytesTotal: 100,
        tick: 7,
        problems: [],
      });
      const health = await get('/api/healthz');
      expect(health.status).toBe(200);
      expect(health.body.migrating).toMatchObject({
        phase: 'importing',
        chatsDone: 3,
        chatsTotal: 10,
        tick: 7,
      });
      expect(health.body.gitSha).toBeTypeOf('string');
      const other = await get('/api/chats');
      expect(other.status).toBe(503);
      expect(other.res.headers.get('retry-after')).toBe('5');
      expect(other.body).toMatchObject({ error: 'migrating', migrating: { chatsTotal: 10 } });
      expect((await get('/api/migration')).body.migrating.phase).toBe('importing');
    } finally {
      await gate.close();
    }
  });
});

describe('startServer with an old store', () => {
  it('listens first, reports migrating, then serves once the records are moved', async () => {
    leaveOldStore(150);
    const seen: Array<{ status: number; migrating: boolean; other: number }> = [];
    let started = false;
    const exits: number[] = [];
    // The port is chosen by the OS, so find it through the gate the way a client would: poll the config port.
    // Use a fixed free port.
    const probe = await import('node:net').then(
      (net) =>
        new Promise<number>((resolve) => {
          const s = net.createServer().listen(0, '127.0.0.1', () => {
            const p = (s.address() as { port: number }).port;
            s.close(() => resolve(p));
          });
        }),
    );
    const booting = startServer(config({ port: probe }), false, (c) => exits.push(c)).then((r) => {
      started = true;
      return r;
    });
    const poll = async () => {
      while (!started) {
        try {
          const h = await fetch(`http://127.0.0.1:${probe}/api/healthz`);
          const body = (await h.json()) as { migrating?: unknown };
          const o = await fetch(`http://127.0.0.1:${probe}/api/chats`);
          seen.push({ status: h.status, migrating: body.migrating !== undefined, other: o.status });
        } catch {
          // Not listening yet.
        }
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    const [{ app }] = await Promise.all([booting, poll()]);
    try {
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.some((s) => s.migrating && s.status === 200 && s.other === 503)).toBe(true);
      const after = await fetch(`http://127.0.0.1:${probe}/api/healthz`);
      const body = (await after.json()) as { ok: boolean; migrating?: unknown };
      expect(body.ok).toBe(true);
      expect(body.migrating).toBeUndefined();
      expect((await fetch(`http://127.0.0.1:${probe}/api/chats`)).status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('a stop during the migration closes the listener and exits cleanly', async () => {
    leaveOldStore(400);
    const exits: number[] = [];
    const probe = await import('node:net').then(
      (net) =>
        new Promise<number>((resolve) => {
          const s = net.createServer().listen(0, '127.0.0.1', () => {
            const p = (s.address() as { port: number }).port;
            s.close(() => resolve(p));
          });
        }),
    );
    void startServer(config({ port: probe }), false, (c) => exits.push(c)).catch(() => undefined);
    for (let i = 0; i < 400 && exits.length === 0; i++) {
      try {
        await fetch(`http://127.0.0.1:${probe}/api/healthz`);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    process.emit('SIGTERM');
    expect(exits).toEqual([0]);
    await expect(fetch(`http://127.0.0.1:${probe}/api/healthz`)).rejects.toThrow();
  });
});
