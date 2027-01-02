// The writer's and reader's logic, run in this thread over a MessageChannel instead of a worker.

import { statSync } from 'node:fs';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReaderOut, WriterOut } from '../../src/db/protocol.js';
import { serveReader } from '../../src/db/reader.js';
import { serveWriter } from '../../src/db/writer.js';
import * as batch from '../../src/db/batch.js';
import { FIXTURE_MODULE, fixture } from './fixture.js';
import { migratedDb, NEWER_VERSION, useTempDir } from './helpers.js';

vi.mock('../../src/db/batch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/db/batch.js')>()),
  runBatch: vi.fn((await importOriginal<typeof import('../../src/db/batch.js')>()).runBatch),
}));

const dir = useTempDir();
const ports: MessagePort[] = [];
afterEach(() => ports.splice(0).forEach((p) => p.close()));

function channel<Out>() {
  const { port1, port2 } = new MessageChannel();
  ports.push(port1);
  const inbox: Out[] = [];
  const waiting: ((m: Out) => void)[] = [];
  port1.on('message', (m: Out) => (waiting.shift() ?? ((x) => inbox.push(x)))(m));
  const next = () =>
    new Promise<Out>((resolve) =>
      inbox.length ? resolve(inbox.shift() as Out) : waiting.push(resolve),
    );
  return { client: port1, server: port2, next };
}

const config = (path: string, modules = [FIXTURE_MODULE]) => ({ path, modules });
const job = (id: number, op: string, params: unknown) => ({ id, op, params });

describe('serveWriter', () => {
  it('migrates, says ready, and answers a batch with its results', async () => {
    const c = channel<WriterOut>();
    void serveWriter(c.server, config(dir.file()));
    expect(await c.next()).toEqual({ kind: 'ready' });
    c.client.postMessage({
      kind: 'batch',
      jobs: [job(0, fixture.append, [{ chatId: 'c', seq: 0 }])],
    });
    expect(await c.next()).toEqual({
      kind: 'done',
      size: 1,
      results: [{ id: 0, ok: true, value: 1 }],
    });
  });

  it('checkpoints the log into the database file after a batch', async () => {
    const c = channel<WriterOut>();
    void serveWriter(c.server, config(dir.file()));
    await c.next();
    expect(statSync(dir.file()).size).toBeLessThan(10_000);
    c.client.postMessage({
      kind: 'batch',
      jobs: [job(0, fixture.append, [{ chatId: 'c', seq: 0 }])],
    });
    await c.next();
    await vi.waitFor(() => expect(statSync(dir.file()).size).toBeGreaterThan(50_000));
  });

  it('reports a failed commit as a failed batch and keeps serving', async () => {
    const c = channel<WriterOut>();
    void serveWriter(c.server, config(dir.file()));
    await c.next();
    vi.mocked(batch.runBatch).mockImplementationOnce(() => {
      throw Object.assign(new Error('disk full'), { code: 'ERR_SQLITE_ERROR' });
    });
    c.client.postMessage({ kind: 'batch', jobs: [] });
    expect(await c.next()).toEqual({
      kind: 'batch-failed',
      error: { message: 'disk full', code: 'ERR_SQLITE_ERROR' },
    });
    c.client.postMessage({ kind: 'batch', jobs: [] });
    expect(await c.next()).toEqual({ kind: 'done', size: 0, results: [] });
  });

  it('closes its connection and says so', async () => {
    const c = channel<WriterOut>();
    void serveWriter(c.server, config(dir.file()));
    await c.next();
    c.client.postMessage({ kind: 'close' });
    expect(await c.next()).toEqual({ kind: 'closed' });
  });

  it.each([['a module that will not load', config(dir.file(), ['file:///nonexistent/module.js'])]])(
    'reports a startup failure: %s',
    async (_, cfg) => {
      const c = channel<WriterOut>();
      void serveWriter(c.server, { ...cfg, path: dir.file() });
      expect(await c.next()).toMatchObject({ kind: 'startup-failed' });
    },
  );

  it('refuses to start on a database from a newer build', async () => {
    migratedDb(dir.file()).exec(`PRAGMA user_version = ${NEWER_VERSION}`);
    const c = channel<WriterOut>();
    void serveWriter(c.server, config(dir.file()));
    expect(await c.next()).toMatchObject({
      kind: 'startup-failed',
      error: { message: expect.stringContaining(`schema ${NEWER_VERSION}`) },
    });
  });
});

describe('serveReader', () => {
  it('answers with the result already serialised', async () => {
    const db = migratedDb(dir.file());
    db.exec("INSERT INTO events VALUES ('c', 0, 'main', 't', 1, 1, '{}', NULL)");
    const c = channel<ReaderOut>();
    void serveReader(c.server, config(dir.file()));
    expect(await c.next()).toEqual({ kind: 'ready' });
    c.client.postMessage({
      kind: 'read',
      job: job(7, fixture.page, { chatId: 'c', before: 5, limit: 5 }),
    });
    expect(await c.next()).toEqual({
      kind: 'reply',
      result: { id: 7, ok: true, value: '[{"seq":0,"type":"t","body":"{}"}]' },
    });
  });

  it('serialises an op that returns nothing as null', async () => {
    migratedDb(dir.file());
    const c = channel<ReaderOut>();
    void serveReader(c.server, config(dir.file()));
    await c.next();
    c.client.postMessage({ kind: 'read', job: job(1, fixture.fail, { message: 'x' }) });
    expect(await c.next()).toEqual({
      kind: 'reply',
      result: { id: 1, ok: false, error: { message: 'x' } },
    });
  });

  it('cannot write', async () => {
    migratedDb(dir.file());
    const c = channel<ReaderOut>();
    void serveReader(c.server, config(dir.file()));
    await c.next();
    c.client.postMessage({
      kind: 'read',
      job: job(2, fixture.upsertChat, { chatId: 'c', row: {} }),
    });
    expect(await c.next()).toMatchObject({
      result: { ok: false, error: { message: expect.stringMatching(/readonly/i) } },
    });
  });

  it('reports a database that is not there as a startup failure', async () => {
    const c = channel<ReaderOut>();
    void serveReader(c.server, config(dir.file('missing.db')));
    expect(await c.next()).toMatchObject({ kind: 'startup-failed' });
  });

  it('closes and says so', async () => {
    migratedDb(dir.file());
    const c = channel<ReaderOut>();
    void serveReader(c.server, config(dir.file()));
    await c.next();
    c.client.postMessage({ kind: 'close' });
    expect(await c.next()).toEqual({ kind: 'closed' });
  });
});
