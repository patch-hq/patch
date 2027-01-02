// An answer that comes after the asking process's credential has run out (a request can wait overnight) must not
// let its turn carry on into a 401: the call is taken as gone, the process ended, and the host runs the request.
// Runs the real session over a scripted `claude`.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import { stopCard } from './helpers/accessCard.js';
import { LateRuns } from '../src/permission/late.js';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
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

const clock = { now: Date.now(), expires: 0 };

function make() {
  const home = mkdtempSync(join('/tmp', 'sd-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'sdf-')));
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: fakeClaudeSessions(),
    ...withAvailability(
      fakeAccountService({
        resolveCredential: async () => ({ ok: true, accessToken: 'tok', expiresAt: clock.expires }),
      }),
    ),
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
    now: () => clock.now,
    generateChatId: () => 'chat-1',
  });
  return { daemon, folder, events };
}

describe('an answer after the credential has lapsed', () => {
  const card = stopCard;
  const run = { method: 'POST', path: '/x', body: {}, restricted: false };

  async function asked(expiresIn: number) {
    clock.now = Date.now();
    clock.expires = clock.now + expiresIn;
    const { daemon, folder } = make();
    const told: string[] = [];
    const lines: Array<Record<string, unknown>> = [];
    const said: Array<{ localId: string; text: string }> = [];
    const ran: string[] = [];
    daemon.permissions.setLate(
      new LateRuns({
        say: (_c, localId, text) => void said.push({ localId, text }),
        inject: async () => {
          ran.push('run');
          return { status: 200, body: 'ok' };
        },
        record: (_c, localId, line) => {
          told.push(localId);
          lines.push(line as unknown as Record<string, unknown>);
        },
        render: (id, slots) => `${id} ${JSON.stringify(slots)}`,
        restrictedNow: () => false,
        cancel: () => undefined,
      }),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'hello', localId: 'D1', fromUser: true });
    await until(() => daemon.chatState.get(chatId)?.activity === 'running', 'the turn to start');
    const left = new AbortController();
    const call = daemon.permissions.ask(chatId, 'ap-1', { access: card, run }, left.signal);
    return { daemon, folder, chatId, told, ran, call, lines, said };
  }

  it('ends the process and runs the request at once, its call gone', async () => {
    const { daemon, chatId, told, ran, call } = await asked(60_000);
    // Overnight: the credential ran out while the request waited.
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    await until(() => told.length > 0, 'the host to run it');
    expect(ran).toEqual(['run']);
    expect(told).toEqual(['permission:ap-1']);
    expect(daemon.permissions.hasPending(chatId)).toBe(false);
    // The process that would have met the 401 is gone, and its turn with it.
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the turn to end');
    void call;
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('hands the answer to the waiting call while the credential holds', async () => {
    const { daemon, chatId, told, ran, call } = await asked(3_600_000);
    daemon.permissions.respond({ requestId: 'ap-1', decision: 'approve', fromApp: true });
    expect(await call).toMatchObject({ approve: true });
    expect(ran).toEqual([]);
    expect(told).toEqual([]);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  const args = { file_path: '/tmp/a.ts', old_string: 'a', new_string: 'b' };

  it("keeps a tool's allowance for the fresh turn, which is let through once without a second card", async () => {
    const { daemon, chatId, told, lines } = await asked(60_000);
    const first = daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c1',
    });
    const card = daemon.permissions.requestsFor(chatId).find((r) => r.request.tool === 'Edit')!;
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: card.requestId, decision: 'approve', fromApp: true });
    await until(
      () => lines.some((l) => l['requestId'] === card.requestId),
      'the fresh turn to be told',
    );
    expect(lines.find((l) => l['requestId'] === card.requestId)).toMatchObject({
      outcome: 'allowed',
      ran: 'no',
    });
    void first;
    // The fresh turn makes the call again, with a new id of its own.
    expect(
      await daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
        callId: 'c2',
      }),
    ).toMatchObject({ approve: true });
    expect(daemon.permissions.requestsFor(chatId).filter((r) => r.request.tool === 'Edit')).toEqual(
      [],
    );
    expect(told.filter((t) => t === `permission:${card.requestId}`)).toHaveLength(1);
    // Used once: the same call again asks.
    void daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c3',
    });
    expect(daemon.permissions.requestsFor(chatId).some((r) => r.request.tool === 'Edit')).toBe(
      true,
    );
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('ends the kept allowance when the fresh turn ends, so a later call asks', async () => {
    const { daemon, folder, chatId, lines } = await asked(60_000);
    void daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c1',
    });
    const card = daemon.permissions.requestsFor(chatId).find((r) => r.request.tool === 'Edit')!;
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: card.requestId, decision: 'approve', fromApp: true });
    await until(() => lines.length > 0, 'the fresh turn to be told');
    // The line is a fake here, so the fresh turn is a message sent by hand.
    void daemon.intake.sendInput({ chatId, message: 'again', localId: 'D2', fromUser: true });
    await sleep(500);
    expect(daemon.permissions.hasKept(chatId)).toBe(true);
    writeFileSync(join(folder, 'release-hello'), '');
    writeFileSync(join(folder, 'release-again'), '');
    await until(() => !daemon.permissions.hasKept(chatId), 'the fresh turn to end it');
    // Nothing is kept for a later turn, however little time has passed: no timer decides it.
    expect(daemon.permissions.hasKept(chatId)).toBe(false);
    void daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c2',
    });
    expect(daemon.permissions.requestsFor(chatId).some((r) => r.request.tool === 'Edit')).toBe(
      true,
    );
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('does not let a different input through on the kept allowance', async () => {
    const { daemon, chatId, lines } = await asked(60_000);
    void daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c1',
    });
    const card = daemon.permissions.requestsFor(chatId).find((r) => r.request.tool === 'Edit')!;
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: card.requestId, decision: 'approve', fromApp: true });
    await until(() => lines.length > 0, 'the fresh turn to be told');
    void daemon.permissions.request(
      chatId,
      'Edit',
      { ...args, new_string: 'c' },
      'edit',
      undefined,
      undefined,
      { callId: 'c2' },
    );
    expect(
      daemon.permissions.requestsFor(chatId).filter((r) => r.request.tool === 'Edit'),
    ).toHaveLength(1);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('tells the fresh turn of a denial, with nothing kept', async () => {
    const { daemon, chatId, lines } = await asked(60_000);
    void daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c1',
    });
    const card = daemon.permissions.requestsFor(chatId).find((r) => r.request.tool === 'Edit')!;
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: card.requestId, decision: 'deny', fromApp: true });
    await until(
      () => lines.some((l) => l['requestId'] === card.requestId),
      'the fresh turn to be told',
    );
    expect(lines.find((l) => l['requestId'] === card.requestId)).toMatchObject({
      outcome: 'denied',
      ran: 'no',
    });
    await until(() => daemon.chatState.get(chatId)?.activity === 'idle', 'the turn to end');
    void daemon.permissions.request(chatId, 'Edit', args, 'edit', undefined, undefined, {
      callId: 'c2',
    });
    expect(daemon.permissions.requestsFor(chatId).some((r) => r.request.tool === 'Edit')).toBe(
      true,
    );
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  const question = {
    questions: [
      { question: 'Which date library?', header: 'Lib', options: [], multiSelect: false },
    ],
  };
  const pick = JSON.stringify({ 'Which date library?': 'Luxon' });

  it("tells the fresh turn a question's answers once, as the question's own, with no second question", async () => {
    const { daemon, chatId, told, said } = await asked(60_000);
    await until(
      () => !daemon.sessionTurns.personWaits(chatId, daemon.events.branchIdFor(chatId)),
      'the agent to begin the message',
    );
    void daemon.permissions.request(
      chatId,
      'AskUserQuestion',
      question,
      'q',
      undefined,
      undefined,
      {
        callId: 'q1',
      },
    );
    const card = daemon.permissions
      .requestsFor(chatId)
      .find((r) => r.request.tool === 'AskUserQuestion')!;
    clock.now += 3_600_000;
    daemon.permissions.respond({
      requestId: card.requestId,
      decision: 'approve_with_edits',
      editedNewString: pick,
      fromApp: true,
    });
    await until(() => said.length > 0, 'the fresh turn to be told');
    expect(said).toHaveLength(1);
    expect(said[0]!.localId).toBe(`question:${card.requestId}`);
    expect(said[0]!.text).toContain('agent.question-answered');
    expect(said[0]!.text).toContain('Which date library?: Luxon');
    // Not a Permission line, and nothing kept to ask again.
    expect(told).toEqual([]);
    await sleep(300);
    expect(said).toHaveLength(1);
    expect(
      daemon.permissions.requestsFor(chatId).filter((r) => r.request.tool === 'AskUserQuestion'),
    ).toEqual([]);
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);

  it('tells the fresh turn when a question is declined', async () => {
    const { daemon, chatId, said } = await asked(60_000);
    await until(
      () => !daemon.sessionTurns.personWaits(chatId, daemon.events.branchIdFor(chatId)),
      'the agent to begin the message',
    );
    void daemon.permissions.request(
      chatId,
      'AskUserQuestion',
      question,
      'q',
      undefined,
      undefined,
      {
        callId: 'q1',
      },
    );
    const card = daemon.permissions
      .requestsFor(chatId)
      .find((r) => r.request.tool === 'AskUserQuestion')!;
    clock.now += 3_600_000;
    daemon.permissions.respond({ requestId: card.requestId, decision: 'deny', fromApp: true });
    await until(() => said.length > 0, 'the fresh turn to be told');
    expect(said[0]!.text).toContain('agent.question-declined');
    await daemon.sessionTurns.close(chatId, 'archive');
  }, 30_000);
});
