// A job's concurrency slot across a server restart (spec/08 ## Concurrency).
// The server restores what it last knew about each chat, so a chat last known
// to have finished gives its slot back at once, a chat last known to be working
// keeps it, and only a chat the server genuinely knows nothing about waits for
// the bounded timeout.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Database } from '../src/db/database.js';
import { LiveChatState } from '../src/live-chat-state.js';
import { RECORD_MODULES } from '../src/record-modules.js';
import { Roster } from '../src/roster.js';
import { migratedDb } from './db/helpers.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import type { Job } from '../src/jobs/types.js';
import { createHostFacts } from './support/turn-facts.js';

const logger = pino({ level: 'debug' });
const JOB_ID = 'j_00000000000000000000000012';

const job: Job = {
  id: JOB_ID,
  name: 'app updates',
  enabled: true,
  trigger: {
    type: 'webhook',
    address: 'a_test',
  },
  filter: null,
  action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
  createdAt: 1,
  updatedAt: 1,
  concurrency: 1,
};

const seqIds = (): (() => string) => {
  let n = 0;
  return () => `id${++n}`;
};

const spawned = (chatId: string): WireEvent =>
  ({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/work' }) as WireEvent;
const state = (chatId: string, activity: string, over: Record<string, unknown> = {}): WireEvent =>
  ({
    type: 'chat.state',
    chatId,
    hostId: 'd1',
    activity,
    permissionMode: 'bypassPermissions',
    lastUpdated: 1,
    ...over,
  }) as WireEvent;
/** What a host reports for a chat that took its first message and has been idle since a while after the slot began. */
const finishedReport = (chatId: string): WireEvent =>
  state(chatId, 'idle', { preview: 'go', lastUpdated: Date.now() + 60_000 });
/** A host attaching: it names the chats it is working on, so every other chat of its is at rest. */
const snapshot = (working: string[] = []): WireEvent =>
  ({
    type: 'host.chat_facts',
    hostId: 'd1',
    complete: true,
    chats: working.map((chatId) => ({
      chatId,
      turns: [{ turnId: 't1', startedAt: 1, endedAt: null }],
      requests: [],
      pending: 0,
      owed: null,
      retrying: null,
      declaredQuestion: false,
      toolSince: null,
      failed: null,
      accountId: null,
    })),
  }) as unknown as WireEvent;
const foldersList = (): WireEvent =>
  ({ type: 'folders.list', hostId: 'd1', roots: [], recent: [] }) as WireEvent;

const spawnRequests = (link: InProcessHostLink): string[] =>
  link.sent
    .filter((s) => s.event.type === 'chat.spawn_request')
    .map((s) => (s.event.type === 'chat.spawn_request' ? s.event.chatId : ''));

describe('a job slot across a server restart', () => {
  let dir: string;
  let dbPath: string;
  const open: Database[] = [];
  /** The host reports facts (a turn started, a turn ended); the server decides. */
  let hostFacts = createHostFacts('d1');
  const emitHost = async (link: InProcessHostLink, e: WireEvent): Promise<void> => {
    for (const f of hostFacts(e)) await link.emit(f);
  };

  beforeEach(() => {
    hostFacts = createHostFacts('d1');
    dir = mkdtempSync(join(tmpdir(), 'patch-slotrestart-'));
    dbPath = join(dir, 'patch.db');
  });
  afterEach(async () => {
    await Promise.all(open.splice(0).map((d) => d.close()));
    rmSync(dir, { recursive: true, force: true });
  });

  /** One server process: the roster on disk, a chat state, a dispatcher and the link between them, wired as app.ts does. */
  async function boot() {
    migratedDb(dbPath).close();
    const db = await Database.open({
      path: dbPath,
      modules: RECORD_MODULES,
      onFatal: (e) => {
        throw e;
      },
    });
    open.push(db);
    const link = new InProcessHostLink();
    const chats = new LiveChatState({
      roster: new Roster(db),
      logger,
    });
    link.setEventGate((e) => chats.gate(e));
    link.onEvent((e) => void chats.observe(e));
    const dispatcher = new JobDispatcher({
      timeZone: () => 'UTC',
      dataDir: dir,
      logs: new JobLogs(dir),
      hostLink: link,
      logger,
      idGenerator: seqIds(),
      chatsReady: async (ids) => {
        await Promise.all(ids.map((id) => chats.open(id)));
        return new Map();
      },
      chatStatus: {
        onStatus: (l) => chats.onStatus(l),
        onHostSynced: (l) => chats.onHostSynced(l),
        status: (chatId) => chats.held(chatId)?.chatStatus,
        expectSpawn: (chatId, spawn) => chats.expectSpawn(chatId, spawn),
        jobOf: (chatId) => chats.held(chatId)?.jobId ?? null,
      },
    });
    const settle = async (): Promise<void> => {
      await chats.settled();
      await dispatcher.settled();
    };
    return { link, chats, dispatcher, db, settle };
  }

  /** The state a first process leaves behind: a fire running in a chat, one more waiting. */
  async function firstProcess(
    lastKnown: 'running' | 'idle' | 'errored' | 'never-ran',
  ): Promise<string> {
    const p = await boot();
    expect((await p.dispatcher.dispatch(job, { n: 1 }, 'webhook')).status).toBe('sent');
    expect((await p.dispatcher.dispatch(job, { n: 2 }, 'webhook')).status).toBe('queued');
    const chatId = spawnRequests(p.link)[0] as string;
    await emitHost(p.link, spawned(chatId));
    await p.settle();
    await p.settle();
    // A chat that has only been announced reports idle, before its first turn.
    if (lastKnown !== 'never-ran') await emitHost(p.link, state(chatId, 'running'));
    await p.settle();
    // A dispatcher acts once on startup, a tick after it is built. Let that happen
    // before this process "stops", or it would run against the next one's files.
    await Promise.resolve();
    p.dispatcher.close();
    // What the roster last knew. The dispatcher is down before the chat finishes,
    // which is how a slot is left behind for a chat that is done.
    if (lastKnown !== 'running' && lastKnown !== 'never-ran') {
      for (const f of hostFacts(state(chatId, lastKnown))) await p.chats.observe(f);
    }
    await p.chats.settled();
    await p.db.close();
    open.length = 0;
    return chatId;
  }

  it('a chat last known to have finished gives its slot back at once, without waiting for the timeout', async () => {
    await firstProcess('idle');
    const p = await boot();
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 1 });

    p.link.setStatus('offline');
    p.link.setStatus('online');
    await p.link.emit(snapshot()); // the host is back and working on nothing
    await p.settle();

    expect(spawnRequests(p.link)).toHaveLength(1); // the waiting fire went out
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 0 });
    p.dispatcher.close();
  });

  it('a chat last known to have errored gives its slot back too', async () => {
    await firstProcess('errored');
    const p = await boot();
    p.link.setStatus('offline');
    p.link.setStatus('online');
    await p.link.emit(snapshot());
    await p.settle();
    expect(spawnRequests(p.link)).toHaveLength(1);
    p.dispatcher.close();
  });

  it('a chat last known to be working keeps its slot, and frees it when it finishes', async () => {
    const chatId = await firstProcess('running');
    const p = await boot();
    p.link.setStatus('offline');
    p.link.setStatus('online');
    await p.link.emit(snapshot([chatId]));
    await p.settle();
    expect(spawnRequests(p.link)).toHaveLength(0);
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 1 });

    // The host reports it finished: the slot goes, once.
    await emitHost(p.link, state(chatId, 'idle'));
    await p.settle();
    expect(spawnRequests(p.link)).toHaveLength(1);
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 0 });
    p.dispatcher.close();
  });

  it('a chat the server knows nothing about keeps its slot, and the host closing its list does not free it', async () => {
    await firstProcess('idle');
    rmSync(dbPath); // nothing was saved: the server really does not know this chat
    const p = await boot();
    p.link.setStatus('offline');
    p.link.setStatus('online');
    await p.settle();
    await p.link.emit(snapshot());
    await emitHost(p.link, foldersList()); // the host reports, and does not mention that chat
    await p.settle();
    await Promise.resolve();
    expect(spawnRequests(p.link)).toHaveLength(0);
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 1 });
    p.dispatcher.close();
  });

  it('with nothing saved, the host telling the server the chat is idle frees the slot as soon as its list closes', async () => {
    const chatId = await firstProcess('idle');
    rmSync(dbPath); // the first start after this change, or a lost file
    const p = await boot();
    p.link.setStatus('offline');
    p.link.setStatus('online');
    await p.settle();
    expect(spawnRequests(p.link)).toHaveLength(0); // unknown for now

    // The host re-announces: the chat exists and is idle, then its list closes.
    await emitHost(p.link, spawned(chatId));
    await emitHost(p.link, finishedReport(chatId));
    await emitHost(p.link, foldersList());
    await p.link.emit(snapshot());
    await p.settle();
    await Promise.resolve();

    expect(spawnRequests(p.link)).toHaveLength(1);
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 0 });
    p.dispatcher.close();
  });

  it('with nothing saved, a chat the host reports as still working keeps its slot', async () => {
    const chatId = await firstProcess('idle');
    rmSync(dbPath);
    const p = await boot();
    p.link.setStatus('offline');
    p.link.setStatus('online');
    await p.settle();
    await emitHost(p.link, spawned(chatId));
    await emitHost(p.link, state(chatId, 'running'));
    await emitHost(p.link, foldersList());
    await p.link.emit(snapshot([chatId]));
    await p.settle();
    await Promise.resolve();
    expect(spawnRequests(p.link)).toHaveLength(0);
    expect(p.dispatcher.counts(JOB_ID)).toEqual({ inFlight: 1, queued: 1 });
    p.dispatcher.close();
  });
});
