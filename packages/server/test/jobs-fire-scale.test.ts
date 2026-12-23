// Releasing one queued fire must cost the same however many are queued: counted
// as reads of fire files, not timed.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { StatusFeed } from './helpers/status-feed.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { LiveFire } from '../src/jobs/fire.js';

const reads: string[] = [];
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      reads.push(String(args[0]));
      return actual.readFileSync(...args);
    },
  };
});
const { JobDispatcher } = await import('../src/jobs/dispatcher.js');
const { JobLogs } = await import('../src/jobs/logs.js');

const JOB = 'j_00000000000000000000000012';

function seed(dir: string, queued: number): void {
  const fires = join(dir, 'fires');
  mkdirSync(fires, { recursive: true });
  const base = {
    jobId: JOB,
    trigger: 'cron',
    payloadDigest: 'd',
    limit: 1,
  } as const;
  const write = (f: LiveFire): void =>
    writeFileSync(join(fires, `${f.id}.json`), JSON.stringify(f), 'utf8');
  write({
    ...base,
    id: 'running',
    createdAt: 1,
    state: 'running',
    slot: true,
    sentAt: Date.now(),
    delivery: {
      kind: 'chat',
      actionType: 'spawn',
      hostId: 'd1',
      chatId: 'chat-running',
      localId: 'l-running',
      message: 'go',
      source: { kind: 'job', jobId: JOB },
    },
  });
  for (let i = 0; i < queued; i++) {
    const id = `q${String(i).padStart(6, '0')}`;
    write({
      ...base,
      id,
      createdAt: 10 + i,
      state: 'queued',
      slot: false,
      delivery: {
        kind: 'chat',
        actionType: 'spawn',
        hostId: 'd1',
        chatId: `chat-${id}`,
        localId: `l-${id}`,
        folder: '/work',
        message: 'go',
        source: { kind: 'job', jobId: JOB },
        create: { hidden: false },
        mustCreate: true,
      },
    });
  }
}

/** Reads of fire files it takes to free the one running slot and release the head of the queue. */
async function readsToRelease(dir: string): Promise<number> {
  const link = new InProcessHostLink();
  const feed = new StatusFeed();
  const disp = new JobDispatcher({
    dataDir: dir,
    logs: new JobLogs(dir),
    hostLink: link,
    logger: pino({ level: 'silent' }),
    timeZone: () => 'UTC',
    chatStatus: feed,
  });
  try {
    await disp.settled();
    reads.length = 0;
    feed.set('chat-running', 'running');
    feed.set('chat-running', 'idle');
    await disp.settled();
    const spawns = link.sent.filter((s) => s.event.type === 'chat.spawn_request');
    expect(spawns.map((s) => (s.event as { chatId: string }).chatId)).toEqual(['chat-q000000']);
    return reads.filter((p) => p.includes('/fires/')).length;
  } finally {
    disp.close();
  }
}

describe('releasing a queued fire at scale', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('reads the same few fire files with 20,000 queued as with 20', async () => {
    const small = mkdtempSync(join(tmpdir(), 'patch-scale-'));
    const large = mkdtempSync(join(tmpdir(), 'patch-scale-'));
    dirs.push(small, large);
    seed(small, 20);
    seed(large, 20_000);
    const few = await readsToRelease(small);
    const many = await readsToRelease(large);
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
    expect(many).toBeLessThanOrEqual(6);
  }, 60_000);
});

describe('releasing held fires at scale', () => {
  it('reads no fire file for a job whose window is still closed, however many are held', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-scale-'));
    try {
      const fires = join(dir, 'fires');
      mkdirSync(fires, { recursive: true });
      for (let i = 0; i < 5000; i++) {
        const id = `h${String(i).padStart(5, '0')}`;
        writeFileSync(
          join(fires, `${id}.json`),
          JSON.stringify({
            id,
            jobId: JOB,
            trigger: 'cron',
            createdAt: i,
            state: 'held',
            payload: {},
          }),
          'utf8',
        );
      }
      const hour = new Date().getUTCHours();
      const at = (h: number): string => `${String(h % 24).padStart(2, '0')}:00`;
      const job = {
        id: JOB,
        name: 'held',
        enabled: true,
        trigger: { type: 'cron', expression: '* * * * *' },
        filter: null,
        window: { start: at(hour + 2), end: at(hour + 3), timezone: 'UTC' },
        action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
        createdAt: 1,
        updatedAt: 1,
      };
      const disp = new JobDispatcher({
        dataDir: dir,
        logs: new JobLogs(dir),
        hostLink: new InProcessHostLink(),
        logger: pino({ level: 'silent' }),
        timeZone: () => 'UTC',
        jobs: {
          get: () => job as never,
          list: () => [],
          onChange: () => () => undefined,
          expireOneOff: () => false,
          disable: () => undefined as never,
        },
      });
      try {
        reads.length = 0;
        expect(await disp.releaseHeld()).toEqual({ released: 0 });
        expect(reads.filter((p) => p.includes('/fires/'))).toEqual([]);
      } finally {
        disp.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
