// A chat nobody talks in (a job's, a patch_agent child's) closes its agent process as soon as it
// settles; a chat a person talks in keeps it for the idle period. Runs the real session over a scripted `claude`.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { LateRuns } from '../src/permission/late.js';
import { resetDurableTurnsForTest } from '../src/durableTurn.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { fakeClaudeSessions } from './support/sessionBackend.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

afterEach(() => resetDurableTurnsForTest());

function make() {
  const home = mkdtempSync(join('/tmp', 'sd-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'sdf-')));
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: fakeClaudeSessions(),
    ...withAvailability(fakeAccountService()),
    durableTurns: {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    },
    emit: (e: WireEvent) => void events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
  return { daemon, folder, events };
}

describe('the agent process dies while a tool of its asked', () => {
  it('ends the request, through the session the process ran in', async () => {
    const { daemon, folder, events } = make();
    const chatId = await daemon.spawner.spawn({ folder });
    // The agent is mid-turn, and asks.
    void daemon.intake.sendInput({ chatId, message: 'first hello', localId: 'D1', fromUser: true });
    await until(() => daemon.chatState.get(chatId)?.activity === 'running', 'the turn to start');
    const asked = daemon.permissions.request(
      chatId,
      'Bash',
      { command: 'ls' },
      'List',
      undefined,
      undefined,
      { callId: 'call-1' },
    );
    expect(daemon.permissions.hasPending(chatId)).toBe(true);
    // Its process finishes the turn and is gone, with the call still open.
    writeFileSync(join(folder, 'exit-after-result'), '');
    writeFileSync(join(folder, 'release-first'), '');
    await until(
      () => !daemon.permissions.hasPending(chatId),
      `the request to end (${JSON.stringify(daemon.chatState.get(chatId)?.activity)})`,
    );
    expect(await asked).toMatchObject({ approve: false, by: 'cancelled' });
    expect(daemon.permissions.hasPending(chatId)).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'chat.permission_response',
        withdrawn: true,
        cause: 'ended',
      }),
    );
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('keeps a question its process was lost for, and tells the chat the answer when it comes', async () => {
    const { daemon, folder } = make();
    const said: Array<{ localId: string; text: string }> = [];
    daemon.permissions.setLate(
      new LateRuns({
        say: (_c, localId, text) => void said.push({ localId, text }),
        inject: () => Promise.reject(new Error('nothing to run')),
        record: () => undefined,
        render: (id, slots) => `${id} ${JSON.stringify(slots)}`,
        restrictedNow: () => false,
        cancel: () => undefined,
      }),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'first hello', localId: 'D1', fromUser: true });
    await until(() => daemon.chatState.get(chatId)?.activity === 'running', 'the turn to start');
    await until(
      () => !daemon.sessionTurns.personWaits(chatId, daemon.events.branchIdFor(chatId)),
      'the agent to begin the message',
    );
    const questions = [{ question: 'Which?', header: 'H', options: [], multiSelect: false }];
    void daemon.permissions.request(
      chatId,
      'AskUserQuestion',
      { questions },
      'q',
      undefined,
      undefined,
      {
        callId: 'q1',
      },
    );
    const card = daemon.permissions.requestsFor(chatId)[0]!;
    writeFileSync(join(folder, 'exit-after-result'), '');
    writeFileSync(join(folder, 'release-first'), '');
    await sleep(800);
    // The process is gone, and the question is still there to be answered.
    expect(daemon.permissions.requestsFor(chatId).map((r) => r.requestId)).toEqual([
      card.requestId,
    ]);
    daemon.permissions.respond({
      requestId: card.requestId,
      decision: 'approve_with_edits',
      editedNewString: JSON.stringify({ 'Which?': 'A' }),
      fromApp: true,
    });
    await until(() => said.length > 0, 'the chat to be told');
    expect(said[0]!.text).toContain('Which?: A');
    expect(daemon.permissions.requestsFor(chatId)).toEqual([]);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('tells the chat when a question its process was lost for runs out of time', async () => {
    const { daemon, folder } = make();
    const said: string[] = [];
    daemon.permissions.setLate(
      new LateRuns({
        say: (_c, _id, text) => void said.push(text),
        inject: () => Promise.reject(new Error('nothing to run')),
        record: () => undefined,
        render: (id) => id,
        restrictedNow: () => false,
        cancel: () => undefined,
      }),
    );
    daemon.permissions.clock.set({ enabled: true, seconds: 5 });
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'first hello', localId: 'D1', fromUser: true });
    await until(() => daemon.chatState.get(chatId)?.activity === 'running', 'the turn to start');
    await until(
      () => !daemon.sessionTurns.personWaits(chatId, daemon.events.branchIdFor(chatId)),
      'the agent to begin the message',
    );
    const questions = [{ question: 'Which?', header: 'H', options: [], multiSelect: false }];
    void daemon.permissions.request(
      chatId,
      'AskUserQuestion',
      { questions },
      'q',
      undefined,
      undefined,
      {
        callId: 'q1',
      },
    );
    writeFileSync(join(folder, 'exit-after-result'), '');
    writeFileSync(join(folder, 'release-first'), '');
    await until(() => said.length > 0, 'the chat to be told it ran out');
    expect(said).toHaveLength(1);
    expect(daemon.permissions.requestsFor(chatId)).toEqual([]);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});
