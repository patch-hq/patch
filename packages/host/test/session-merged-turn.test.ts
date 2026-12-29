// A message that reaches the agent mid-turn is folded into that turn: the agent answers both
// with one result. Both are on the record where they landed, the turn ends once, and the chat
// settles once. Runs the real session over a scripted `claude` that merges as the real one does.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { resetDurableTurnsForTest, type DurableTurnConfig } from '../src/durableTurn.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { asServerSees } from './serverView.js';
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

describe('a message the agent takes into the turn running', () => {
  it('is recorded where it landed, with one result, one end and one settle', async () => {
    const home = mkdtempSync(join('/tmp', 'pm-'));
    const folder = realpathSync(mkdtempSync(join('/tmp', 'pmf-')));
    const events: WireEvent[] = [];
    const cfg: DurableTurnConfig = {
      turnsDir: join(home, 'turns'),
      secret: Buffer.from('a test secret'),
      runner: {
        command: process.execPath,
        args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
      },
    };
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: fakeClaudeSessions(),
      ...withAvailability(fakeAccountService()),
      durableTurns: cfg,
      emit: (e) => void events.push(e),
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    writeFileSync(join(folder, 'merge'), '');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'first job' });
    await until(() => events.some((e) => e.type === 'chat.turn_started'), 'the turn to start');

    void daemon.intake.sendInput({ chatId, message: 'second thing', localId: 'L2' });
    await until(
      () =>
        events.some(
          (e) => e.type === 'chat.message' && (e as { content: string }).content === 'second thing',
        ),
      'the second message to be recorded',
    );
    writeFileSync(join(folder, 'release-first'), '');
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');

    const users = events.filter(
      (e) => e.type === 'chat.message' && (e as { role: string }).role === 'user',
    ) as unknown as Array<{ content: string; midTurn?: boolean }>;
    expect(users.map((m) => [m.content, m.midTurn === true])).toEqual([
      ['first job', false],
      ['second thing', true],
    ]);
    expect(events.filter((e) => e.type === 'chat.turn_started')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'chat.turn_ended')).toHaveLength(1);
    const from = events.findIndex((e) => e.type === 'chat.turn_started');
    const settles = asServerSees(events, from).filter(
      (e) => e.type === 'chat.state' && (e as unknown as { activity: string }).activity === 'idle',
    );
    expect(settles).toHaveLength(1);
    const answers = events.filter(
      (e) => e.type === 'chat.message' && (e as { role: string }).role === 'assistant',
    );
    expect(answers).toHaveLength(1);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('records an automatic message as automatic, not as the user', async () => {
    const home = mkdtempSync(join('/tmp', 'pm-'));
    const folder = realpathSync(mkdtempSync(join('/tmp', 'pmf-')));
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
      emit: (e) => void events.push(e),
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    writeFileSync(join(folder, 'merge'), '');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'first job' });
    await until(() => events.some((e) => e.type === 'chat.turn_started'), 'the turn to start');

    void daemon.intake.sendInput({
      chatId,
      message: 'still there?',
      localId: 'L2',
      origin: 'machine',
    });
    await until(
      () =>
        events.some(
          (e) => (e as { localId?: string }).localId === 'L2' && e.type === 'chat.message',
        ),
      'the message to be recorded',
    );
    expect(
      events.find((e) => e.type === 'chat.message' && (e as { localId?: string }).localId === 'L2'),
    ).toMatchObject({ midTurn: true, origin: 'machine' });
    writeFileSync(join(folder, 'release-first'), '');
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});

describe('a webhook delivery the agent takes into the turn running', () => {
  it("is recorded as the same typed line a delivery that starts a turn gets, with only the job's words as its message", async () => {
    const home = mkdtempSync(join('/tmp', 'pm-'));
    const folder = realpathSync(mkdtempSync(join('/tmp', 'pmf-')));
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
      emit: (e) => void events.push(e),
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    writeFileSync(join(folder, 'merge'), '');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'first job' });
    await until(() => events.some((e) => e.type === 'chat.turn_started'), 'the turn to start');

    const event = { payload: { subject: 'Hi' }, webhook: { id: 'a', name: 'Phone' } };
    void daemon.intake.sendInput({
      chatId,
      message: 'Sort the parcels.',
      localId: 'L2',
      origin: 'machine',
      jobTrigger: true,
      job: { kind: 'job', jobId: 'j1', name: 'Gift deliveries', autonomy: 'Work alone.', event },
    });
    await until(
      () =>
        events.some(
          (e) => e.type === 'chat.message' && (e as { localId?: string }).localId === 'L2',
        ),
      'the delivery to be recorded',
    );
    expect(
      events.find((e) => e.type === 'chat.message' && (e as { localId?: string }).localId === 'L2'),
    ).toMatchObject({
      midTurn: true,
      jobTrigger: true,
      content: 'Sort the parcels.',
      line: {
        type: 'trigger',
        source: 'job',
        detail: 'Gift deliveries',
        event,
        body: 'Sort the parcels.',
      },
    });
    writeFileSync(join(folder, 'release-first'), '');
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});

describe('an agent process left idle', () => {
  it('is closed at the idle deadline, and the next message starts a new one', async () => {
    const home = mkdtempSync(join('/tmp', 'pm-'));
    const folder = realpathSync(mkdtempSync(join('/tmp', 'pmf-')));
    const events: WireEvent[] = [];
    const opened: boolean[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: fakeClaudeSessions(opened),
      ...withAvailability(fakeAccountService()),
      durableTurns: {
        turnsDir: join(home, 'turns'),
        secret: Buffer.from('a test secret'),
        runner: {
          command: process.execPath,
          args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
        },
      },
      sessionIdleCloseMs: 300,
      emit: (e) => void events.push(e),
      logger: silent,
      now: () => Date.now(),
      generateChatId: () => 'chat-1',
    });
    writeFileSync(join(folder, 'release-first'), '');
    writeFileSync(join(folder, 'release-again'), '');
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'first job' });
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
    await until(
      () => !daemon.sessionTurns.owes(chatId) && !daemon.sessionTurns.isOpen(chatId),
      'the session to close',
    );

    await daemon.intake.sendInput({ chatId, message: 'again please', localId: 'L2' });
    expect(opened).toHaveLength(2);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});
