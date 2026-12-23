// What the adversarial review of the dispatcher found, each at the dispatcher: a gate nobody
// answers, a sent fire a restart cannot confirm, an old build's files left beside the migrated copy.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import { JobLogs } from '../src/jobs/logs.js';
import { StatusFeed } from './helpers/status-feed.js';
import type { Job } from '../src/jobs/types.js';

const logger = pino({ level: 'silent' });
const JOB = 'j_00000000000000000000000077';

const job = (over: Partial<Job> = {}): Job => ({
  id: JOB,
  name: 'review',
  enabled: true,
  trigger: { type: 'cron', expression: '*/15 * * * *' },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const runs = (dir: string): Array<Record<string, unknown>> => {
  const path = join(dir, 'runs', `${JOB}.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
};

const put = (dir: string, name: string, file: string, record: unknown): void => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, file), `${JSON.stringify(record)}\n`, 'utf8');
};

describe('dispatcher review fixes', () => {
  let dir: string;
  let link: InProcessHostLink;
  const open: JobDispatcher[] = [];
  const make = (extra: Record<string, unknown> = {}): JobDispatcher => {
    let n = 0;
    const d = new JobDispatcher({
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger,
      timeZone: () => 'UTC',
      idGenerator: () => `id${++n}`,
      ...extra,
    });
    open.push(d);
    return d;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-review-'));
    link = new InProcessHostLink();
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const d of open.splice(0)) d.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a gate its host never answers is a gate-error row once its deadline passes', async () => {
    vi.useFakeTimers();
    const d = make({ ackTimeoutMs: 1000 });
    const gated = job({
      gate: { hostId: 'd1', folder: '/work', command: 'true', timeoutMs: 5000 },
    });
    expect((await d.dispatch(gated, {}, 'cron')).status).toBe('gating');
    await vi.advanceTimersByTimeAsync(5999);
    expect(runs(dir)).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(runs(dir)).toMatchObject([
      { status: 'gate-error', error: expect.stringContaining('did not answer') },
    ]);
  });

  it('a sent fire the restart cannot confirm is a dispatch-error row, not a silent drop', async () => {
    mkdirSync(join(dir, 'fires'), { recursive: true });
    writeFileSync(
      join(dir, 'fires', 'fx.json'),
      JSON.stringify({
        id: 'fx',
        jobId: JOB,
        trigger: 'cron',
        createdAt: 5,
        state: 'sent',
        payloadDigest: 'd',
        slot: false,
        delivery: {
          kind: 'chat',
          actionType: 'spawn',
          hostId: 'd1',
          chatId: 'c1',
          localId: 'l1',
          message: 'go',
          source: { kind: 'job', jobId: JOB },
        },
      }),
    );
    make();
    expect(runs(dir)).toMatchObject([
      { status: 'dispatch-error', error: expect.stringContaining('unconfirmed across a restart') },
    ]);
    expect(existsSync(join(dir, 'fires', 'fx.json'))).toBe(false);
  });

  it('a file an old build left beside the migrated copy is imported, and one it cannot import has a row', async () => {
    put(dir, 'held', `000000000000900-${JOB}-fz.json`, {
      fireId: 'fz',
      jobId: JOB,
      payload: 1,
      trigger: 'cron',
      heldAt: 900,
    });
    put(dir, 'pending', `${JOB}-odd.jsonl`, { jobId: JOB, fireId: 'odd', trigger: 'cron' });
    const d = make();
    expect(d.heldCount(JOB)).toBe(1);
    expect(runs(dir)).toMatchObject([
      { status: 'dispatch-error', trigger: 'cron', error: expect.stringContaining('pending/') },
    ]);
  });

  describe('a slot that timed out across a restart', () => {
    const running = (id: string, delivery: Record<string, unknown>): void => {
      mkdirSync(join(dir, 'fires'), { recursive: true });
      writeFileSync(
        join(dir, 'fires', `${id}.json`),
        JSON.stringify({
          id,
          jobId: JOB,
          trigger: 'cron',
          createdAt: 5,
          state: 'running',
          payloadDigest: 'd',
          slot: true,
          limit: 1,
          sentAt: 5,
          delivery,
        }),
      );
    };
    const chat = {
      kind: 'chat',
      actionType: 'spawn',
      hostId: 'd1',
      chatId: 'c1',
      localId: 'l1',
      message: 'go',
      source: { kind: 'job', jobId: JOB },
    };
    const stops = (): string[] =>
      link.sent
        .filter((s) => s.event.type === 'chat.stop_request')
        .map((s) => (s.event as { chatId: string }).chatId);

    it('sends its stop once the host is back, and a refusal of the server’s own is not a chat failure', async () => {
      running('f1', chat);
      link.setStatus('offline');
      const feed = new StatusFeed();
      feed.expectSpawn('c1', { jobId: JOB, owesFirstTurn: false });
      make({ slotTimeoutMs: 1, chatStatus: feed });
      await vi.waitFor(() => expect(runs(dir)).toMatchObject([{ status: 'slot-timeout' }]));
      expect(stops()).toEqual([]);
      // What the server says if a stop is sent while it cannot name the chat's host.
      await link.emit({
        type: 'chat.error',
        chatId: 'c1',
        error: { code: 'daemon_unavailable', message: 'not known' },
        forSurfaceId: 'jobs-dispatcher',
      } as never);
      expect(runs(dir).map((r) => r.status)).toEqual(['slot-timeout']);
      link.setStatus('online');
      await vi.waitFor(() => expect(stops()).toEqual(['c1']));
    });

    it('sends no stop for a script, which has no chat', async () => {
      running('f2', { kind: 'exec', hostId: 'd1', timeoutMs: 1, command: 'true' });
      make({ slotTimeoutMs: 1 });
      await vi.waitFor(() => expect(runs(dir)).toMatchObject([{ status: 'slot-timeout' }]));
      expect(stops()).toEqual([]);
    });
  });
});
