// The whole app across a restart (spec/01 § Chat state, spec/08 § Concurrency):
// the chat mirror is read back from disk and the job dispatcher settles the slots
// a previous process left behind against it, with the evidence rule wired in.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import type { WireEvent } from '@patch/wire';
import { turnStarted } from './support/turn-facts.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const JOB_ID = 'j_00000000000000000000000012';
// Recent, not a fixed date: the app runs on the real clock, and a slot older than
// its 4 hour timeout is released as expired whatever the mirror says.
const ACQUIRED = Date.now() - 60_000;

describe('the app after a restart', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-app-restart-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** What a previous process left on disk: a held slot, and the chat as the server last knew it. */
  async function leaveBehind(opts: { activity: string }): Promise<string> {
    const { built, link } = await boot();
    await link.emit({ type: 'chat.spawned', chatId: 'c1', hostId: 'd1', folder: '/w' });
    if (opts.activity === 'running') await link.emit(turnStarted('c1', undefined, 'd1'));
    await link.emit({
      type: 'chat.state',
      chatId: 'c1',
      hostId: 'd1',
      folder: '/w',
      permissionMode: 'auto',
      lastUpdated: ACQUIRED + 1,
    } as WireEvent);
    await built.chatState.settled();
    await built.app.close();
    mkdirSync(join(dir, 'inflight'), { recursive: true });
    const file = join(dir, 'inflight', `${JOB_ID}-fire1.json`);
    writeFileSync(
      file,
      JSON.stringify({
        jobId: JOB_ID,
        chatId: 'c1',
        localId: 'fire1',
        acquiredAt: ACQUIRED,
        concurrency: 1,
        trigger: 'webhook',
        actionType: 'spawn',
        hostId: 'd1',
      }),
    );
    // The old directory is imported on boot, so the slot now lives as a fire.
    return join(dir, 'fires', 'fire1.json');
  }

  /** A host attaching: it names the chats it is working on, so every other chat of its is at rest. */
  const hostSnapshot = (working: string[] = []): WireEvent =>
    ({
      type: 'host.chat_facts',
      hostId: 'd1',
      complete: true,
      chats: working.map((chatId) => ({
        chatId,
        turns: [{ branchId: 'main', turnId: 't1' }],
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

  async function boot(first = true) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(61));
    const registry = Registry.load(dir);
    if (first) registry.bootstrapAccount({ keypair: user });
    const link = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink: link });
    return { built, link };
  }

  it('releases a slot at once for a chat last known idle that had been seen working', async () => {
    const slot = await leaveBehind({ activity: 'idle' });
    const { built, link } = await boot(false);
    try {
      expect((await built.chatState.open('c1'))?.chatStatus?.state).toBe('idle');
      link.setStatus('offline');
      link.setStatus('online');
      await link.emit(hostSnapshot());
      await built.chatState.settled();
      await built.jobDispatcher.settled();
      expect(existsSync(slot)).toBe(false);
    } finally {
      await built.app.close();
    }
  });

  it('keeps the slot for a chat last known to be working', async () => {
    const slot = await leaveBehind({ activity: 'running' });
    const { built, link } = await boot(false);
    try {
      link.setStatus('offline');
      link.setStatus('online');
      await link.emit(hostSnapshot(['c1']));
      await built.chatState.settled();
      await built.jobDispatcher.settled();
      expect(existsSync(slot)).toBe(true);
    } finally {
      await built.app.close();
    }
  });

  it('writes the mirror out when it shuts down', async () => {
    const { built, link } = await boot();
    await link.emit({ type: 'chat.spawned', chatId: 'c9', hostId: 'd1', folder: '/w' });
    await built.app.close();
    const again = await boot(false);
    try {
      expect(await again.built.chatState.open('c9')).toBeDefined();
    } finally {
      await again.built.app.close();
    }
  });
});
