import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markWebhookText, type ChatSpawnRequestEvent, type JobSource } from '@patch/wire';
import { wireFor, withWebhookMark } from '../src/jobs/build.js';
import { defaultPromptText } from '../src/prompt-text.js';
import { FireStore } from '../src/jobs/fire-store.js';
import type { LiveFire } from '../src/jobs/fire.js';
import { importWebhookOutbox, readLegacyFires } from '../src/jobs/legacy-import.js';

const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
const JOB = 'j_00000000000000000000000012';

// Records in the shapes the dispatcher wrote before fires had one directory.
const spawnEvent = {
  type: 'chat.spawn_request',
  hostId: 'd1',
  folder: '/work',
  chatId: 'chat-q',
  localId: `job-${JOB}-fq`,
  prompt: 'go',
};
const pending = (fireId: string, over: Record<string, unknown> = {}) => ({
  jobName: 'nightly',
  jobId: JOB,
  fireId,
  event: { ...spawnEvent, chatId: `chat-${fireId}`, localId: `job-${JOB}-${fireId}` },
  createdAt: 100,
  filename: `${JOB}-${fireId}.jsonl`,
  chatId: `chat-${fireId}`,
  localId: `job-${JOB}-${fireId}`,
  trigger: 'cron',
  payloadDigest: 'dig',
  actionType: 'spawn',
  hostId: 'd1',
  folder: '/work',
  ...over,
});
const put = (dir: string, name: string, file: string, record: unknown): void => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, file), `${JSON.stringify(record)}\n`, 'utf8');
};

function oldDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
  put(dir, 'held', `000000000000300-${JOB}-fh.json`, {
    fireId: 'fh',
    jobId: JOB,
    payload: { n: 1 },
    trigger: 'webhook',
    heldAt: 300,
  });
  put(
    dir,
    'queued',
    `${JOB}-fq.jsonl`,
    pending('fq', { concurrency: 1, scope: `${JOB}#a`, timeoutMs: 5 }),
  );
  put(
    dir,
    'pending',
    `${JOB}-fp.jsonl`,
    pending('fp', { lateNotified: true, ackAttempt: 1, retryAfter: 9 }),
  );
  put(dir, 'inflight', `${JOB}-job-${JOB}-fi.json`, {
    jobId: JOB,
    chatId: 'chat-fi',
    localId: `job-${JOB}-fi`,
    acquiredAt: 200,
    concurrency: 2,
    trigger: 'cron',
    actionType: 'spawn',
    hostId: 'd1',
    folder: '/work',
  });
  // A script that holds a slot also has an exec-fires record for its late result.
  put(dir, 'inflight', `${JOB}-job-${JOB}-fs.json`, {
    jobId: JOB,
    chatId: 'exec-fs',
    localId: `job-${JOB}-fs`,
    acquiredAt: 210,
    concurrency: 2,
    trigger: 'cron',
    actionType: 'script',
    hostId: 'd1',
  });
  put(dir, 'exec-fires', 'fs.json', {
    fireId: 'fs',
    jobId: JOB,
    trigger: 'cron',
    payloadDigest: 'sdig',
    hostId: 'd1',
    ts: 50,
  });
  put(dir, 'exec-fires', 'fu.json', {
    fireId: 'fu',
    jobId: JOB,
    trigger: 'manual',
    payloadDigest: 'udig',
    hostId: 'd1',
    folder: '/work',
    ts: 60,
  });
  return dir;
}

describe('legacy import', () => {
  it('reports an unreadable old record as a warning, keeps it in the retired directory and imports the rest', () => {
    const dir = oldDataDir();
    writeFileSync(join(dir, 'inflight', `${JOB}-job-${JOB}-bad.json`), '{trunc', 'utf8');
    const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
    const legacy = readLegacyFires(dir, log as never, 1000);
    legacy.retire();
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ name: `${JOB}-job-${JOB}-bad.json` }),
      'jobs: unreadable old inflight record',
    );
    expect(legacy.fires.some((f) => f.id === 'fh')).toBe(true);
    expect(legacy.unimportable).toMatchObject([{ dir: 'inflight', jobId: JOB }]);
    expect(existsSync(join(dir, 'inflight.migrated-1000', `${JOB}-job-${JOB}-bad.json`))).toBe(
      true,
    );
  });

  it('a webhook’s queued fire is sent marked, with its text inside the mark, whether or not it said so', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    const source = { kind: 'job', jobId: JOB, mark: 'kept' };
    put(dir, 'queued', 'fw.jsonl', pending('fw', { trigger: 'webhook' }));
    put(
      dir,
      'queued',
      'fm.jsonl',
      pending('fm', { trigger: 'webhook', event: { ...spawnEvent, source } }),
    );
    put(dir, 'queued', 'fc.jsonl', pending('fc'));
    const fires = readLegacyFires(dir, logger, 1000).fires as LiveFire[];
    const sent = (id: string) => {
      const fire = withWebhookMark(fires.find((f) => f.id === id)!, undefined);
      const event = wireFor(fire, { chatKnown: false, promptText: defaultPromptText });
      const { prompt, source } = event as ChatSpawnRequestEvent;
      return { prompt, mark: (source as JobSource).mark };
    };
    const { prompt, mark } = sent('fw');
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(prompt).toContain(markWebhookText('go', mark!));
    expect(sent('fm').mark).toBe('kept');
    expect(sent('fc').mark).toBeUndefined();
  });

  it('turns each old directory into fires and renames it', () => {
    const dir = oldDataDir();
    const legacy = readLegacyFires(dir, logger, 1000);
    const store = new FireStore(join(dir, 'fires'), logger, legacy.fires);
    legacy.retire();

    const held = store.get('fh');
    expect(held).toMatchObject({
      state: 'held',
      jobId: JOB,
      trigger: 'webhook',
      payload: { n: 1 },
    });
    expect(store.get('fq')).toMatchObject({
      state: 'queued',
      limit: 1,
      scope: `${JOB}#a`,
      timeoutMs: 5,
      delivery: { kind: 'chat', chatId: 'chat-fq', message: expect.any(String), mustCreate: true },
    });
    expect(store.get('fp')).toMatchObject({
      state: 'waiting_host',
      lateNotified: true,
      jobName: 'nightly',
    });
    expect(JSON.stringify(store.get('fp'))).not.toContain('ackAttempt');
    expect(store.get('fi')).toMatchObject({
      state: 'running',
      slot: true,
      limit: 2,
      sentAt: 200,
      delivery: { kind: 'chat', chatId: 'chat-fi', hostId: 'd1' },
    });
    expect(store.get('fs')).toMatchObject({
      state: 'running',
      slot: true,
      payloadDigest: 'sdig',
      createdAt: 50,
      delivery: { kind: 'exec' },
    });
    expect(store.get('fu')).toMatchObject({ state: 'unanswered', payloadDigest: 'udig' });

    expect(store.held.size(JOB)).toBe(1);
    expect(store.job(JOB)).toMatchObject({ queued: 1, slots: 2 });
    expect(store.waiting.take('d1').map(([id]) => id)).toEqual(['fp']);
    expect(store.announcedHosts()).toEqual(['d1']);
    for (const old of ['held', 'queued', 'inflight', 'pending', 'exec-fires']) {
      expect(existsSync(join(dir, old))).toBe(false);
      expect(existsSync(join(dir, `${old}.migrated-1000`))).toBe(true);
    }
  });

  it('imports nothing on the next boot', () => {
    const dir = oldDataDir();
    const first = readLegacyFires(dir, logger, 1000);
    new FireStore(join(dir, 'fires'), logger, first.fires);
    first.retire();
    expect(readLegacyFires(dir, logger, 1000).fires).toEqual([]);
  });

  it('imports an old directory that has come back beside its migrated copy, and retires it under a new name', () => {
    const dir = oldDataDir();
    readLegacyFires(dir, logger, 1000).retire();
    put(dir, 'held', `000000000000900-${JOB}-fz.json`, {
      fireId: 'fz',
      jobId: JOB,
      payload: 1,
      trigger: 'cron',
      heldAt: 900,
    });
    put(dir, 'queued', `${JOB}-fy.jsonl`, pending('fy', { concurrency: 1 }));
    const again = readLegacyFires(dir, logger, 2000);
    expect(again.fires.map((f) => f.id).sort()).toEqual(['fy', 'fz']);
    again.retire();
    expect(
      readdirSync(dir)
        .filter((n) => n.startsWith('held'))
        .sort(),
    ).toEqual(['held.migrated-1000', 'held.migrated-2000']);
    expect(existsSync(join(dir, 'queued'))).toBe(false);
  });

  it('leaves a fire already in fires/ alone', () => {
    const dir = oldDataDir();
    const first = readLegacyFires(dir, logger, 1000);
    new FireStore(join(dir, 'fires'), logger, first.fires);
    first.retire();
    put(dir, 'queued', `${JOB}-fq.jsonl`, pending('fq', { concurrency: 1 }));
    expect(readLegacyFires(dir, logger, 2000).fires).toEqual([]);
  });

  it('names what it cannot import, and keeps it', () => {
    const dir = oldDataDir();
    mkdirSync(join(dir, 'pending'), { recursive: true });
    writeFileSync(join(dir, 'pending', `${JOB}-bad.jsonl`), '{not json', 'utf8');
    put(dir, 'pending', `${JOB}-odd.jsonl`, { jobId: JOB, fireId: 'odd', trigger: 'cron' });
    const legacy = readLegacyFires(dir, logger, 1000);
    expect(legacy.unimportable.map((u) => [u.dir, u.jobId])).toEqual([
      ['pending', JOB],
      ['pending', JOB],
    ]);
    expect(legacy.fires.some((f) => f.id === 'odd')).toBe(false);
    legacy.retire();
    expect(existsSync(join(dir, 'pending.migrated-1000', `${JOB}-bad.jsonl`))).toBe(true);
  });

  it('starts empty on a data directory that never had any', () => {
    expect(readLegacyFires(mkdtempSync(join(tmpdir(), 'legacy-')), logger, 1000).fires).toEqual([]);
  });

  it('hands the old webhook outbox to the message queue once, as outside content, and retires it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    const event = { type: 'chat.input', chatId: 'c1', message: 'm', localId: 'l1' };
    put(dir, 'subscription-outbox', 's1-a.jsonl', { hostId: 'd1', event });
    const send = vi.fn(() => true);
    importWebhookOutbox(dir, logger, send);
    importWebhookOutbox(dir, logger, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('d1', { ...event, restricted: true });
    expect(existsSync(join(dir, 'subscription-outbox'))).toBe(false);
    expect(existsSync(join(dir, 'subscription-outbox.migrated'))).toBe(true);
  });
});
