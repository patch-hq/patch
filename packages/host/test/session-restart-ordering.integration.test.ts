// What a host does in the first moments after a restart, while a chat's agent is still working under the runner the
// previous host left (spec/02 § Chat sessions: Restarts). Real sessions over real runners and a scripted `claude`
// (fixtures/fake-claude-session.mjs): a message finishes when `release-<its first word>` appears in the chat's folder.

import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import {
  detachDurableTurns,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { endRunners } from './helpers/runners.js';
import { fakeClaudeSessions } from './support/sessionBackend.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const silent = pino({ level: 'silent' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, what: string, state?: () => unknown): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await sleep(25);
  }
  const seen = state === undefined ? '' : `; state: ${JSON.stringify(state())}`;
  throw new Error(`timed out waiting for ${what}${seen}`);
}

interface Rig {
  daemon: Daemon;
  events: WireEvent[];
  home: string;
  folder: string;
  cfg: DurableTurnConfig;
  /** Whether each agent process started was taken over from a previous host's runner. */
  attached: boolean[];
}

const rigs: Rig[] = [];
/** Every host started, the newest last: a restart leaves the one it replaced behind. */
const hosts: Daemon[] = [];

function startHost(rig: Pick<Rig, 'home' | 'cfg' | 'events' | 'attached'>): Daemon {
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(rig.home),
    sdkBackend: fakeClaudeSessions(rig.attached),
    ...withAvailability(fakeAccountService()),
    durableTurns: rig.cfg,
    emit: (e) => void rig.events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => 'chat-1',
  });
  hosts.push(daemon);
  return daemon;
}

function rig(): Rig {
  const home = mkdtempSync(join('/tmp', 'sro-'));
  const folder = realpathSync(mkdtempSync(join('/tmp', 'srof-')));
  const cfg: DurableTurnConfig = {
    turnsDir: join(home, 'turns'),
    secret: Buffer.from('a test secret'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  const parts = { home, folder, cfg, events: [] as WireEvent[], attached: [] as boolean[] };
  const made = { ...parts, daemon: startHost(parts) };
  rigs.push(made);
  return made;
}

afterEach(async () => {
  // The host a restart replaced still hears its agent end, and answers it: it is given time to, then closed too.
  const [current] = hosts.slice(-1);
  await current?.sessionTurns.closeAll('shutdown');
  for (const r of rigs) await endRunners(r.cfg.turnsDir);
  await sleep(300);
  for (const d of hosts.splice(0)) await d.sessionTurns.closeAll('shutdown');
  for (const r of rigs.splice(0)) {
    await endRunners(r.cfg.turnsDir);
    const gone = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
    rmSync(r.home, gone);
    rmSync(r.folder, gone);
  }
  resetDurableTurnsForTest();
});

const release = (r: Rig, word: string): void =>
  writeFileSync(join(r.folder, `release-${word}`), '');

/** What each fake process was given, in the order they arrived. */
function received(r: Rig): string[] {
  const file = join(r.folder, 'received.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => {
      const { content } = (JSON.parse(l) as { message: { content: unknown } }).message;
      return typeof content === 'string'
        ? content
        : ((content as Array<{ type: string; text?: string }>).find((b) => b.type === 'text')
            ?.text ?? '');
    });
}

const endedTurns = (r: Rig): number => r.events.filter((e) => e.type === 'chat.turn_ended').length;

const processesStarted = (r: Rig): number =>
  readFileSync(join(r.folder, 'argv.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l !== '').length;

/** A chat whose agent is part-way through a message when the host goes away, and the host that replaces it. */
async function interruptedChat(r: Rig, beforeRestart?: (chatId: string) => void | Promise<void>) {
  release(r, 'first');
  const chatId = await r.daemon.spawner.spawn({ folder: r.folder, prompt: 'first job' });
  await until(
    () =>
      r.events.some((e) => e.type === 'chat.turn_ended') &&
      r.daemon.chatState.get(chatId)?.activity === 'idle',
    'the first turn to settle',
  );
  void r.daemon.intake.sendInput({ chatId, message: 'running job', localId: 'L1' });
  await until(() => received(r).includes('running job'), 'the agent to begin the message');
  await beforeRestart?.(chatId);
  detachDurableTurns();
  resetDurableTurnsForTest();
  const next = startHost(r);
  r.daemon = next;
  return { chatId, next };
}

describe('a host restart while the agent is working', () => {
  // 2026-11-12: an overdue wake loaded before the runner was reattached started its own turn first,
  // took the reattach marker and killed the surviving runner.
  it('an overdue wake must not kill the reattached runner: it fires after the work in hand', async () => {
    const r = rig();
    const { chatId, next } = await interruptedChat(r, (chatId) => {
      const dir = join(r.home, 'chats', chatId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'wake.json'),
        JSON.stringify({
          chatId,
          message: 'check in',
          fireAt: Date.now() - 13 * 60_000,
          createdAt: 0,
        }),
      );
    });
    next.startup.hydrate();
    await until(() => r.attached.length === 2, 'the agent process to be taken over');
    expect(r.attached[1]).toBe(true);
    // The process that was working is the one still working: nothing was started beside it.
    expect(received(r).filter((m) => m === 'running job')).toHaveLength(1);
    expect(processesStarted(r)).toBe(1);

    release(r, 'running');
    release(r, 'An');
    await until(() => received(r).some((m) => m.includes('check in')), 'the wake to be delivered');
    // Nothing was refused on the way: the wake did not try to start a second process beside the one taken over.
    expect(r.events.filter((e) => e.type === 'chat.error')).toEqual([]);
    expect(received(r).filter((m) => m === 'running job')).toHaveLength(1);
    expect(processesStarted(r)).toBe(1);
    await until(() => next.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
  }, 60_000);

  // 2026-11-23, a self-update: a message the server held across the restart arrived after auth but before
  // `host.reconciled`. It started a turn at once, which retired the surviving runner and killed its agent.
  it('a message arriving before reconcile queues: nothing starts until the runner is taken over', async () => {
    const r = rig();
    const { chatId, next } = await interruptedChat(r);
    next.startup.hydrate({ deferWorkUntilReconciled: true });
    void next.intake.sendInput({ chatId, message: 'sent during the restart', localId: 'L2' });
    await sleep(150);
    // Accepted into the ledger and waiting behind the work in hand: nothing is run until the runner is taken over.
    expect(r.attached).toEqual([false]);
    expect(received(r).some((m) => m.includes('sent during the restart'))).toBe(false);
    expect(next.sessionTurns.owes(chatId)).toBe(true);

    next.startup.resumeAfterReconciliation();
    await until(() => r.attached.length === 2, 'the agent process to be taken over');
    expect(r.attached[1]).toBe(true);
    expect(processesStarted(r)).toBe(1);
    release(r, 'running');
    // The carried message joins the running job, as the agent is told it arrived while it worked.
    release(r, 'The');
    // Flaky in CI only (12 and 13 Dec; failed twice on 17 Dec): what the chat and its agent were doing is in the error.
    await until(
      () => next.chatState.get(chatId)?.activity === 'idle',
      'the carried message to settle',
      () => ({
        activity: next.chatState.get(chatId)?.activity,
        received: received(r),
        processes: processesStarted(r),
        attached: r.attached,
        events: r.events.slice(-12).map((e) => e.type),
      }),
    );
    expect(received(r).filter((m) => m === 'running job')).toHaveLength(1);
  }, 60_000);

  it('a waiting message can still be edited once the host has restarted', async () => {
    const r = rig();
    const { chatId, next } = await interruptedChat(r, async (chatId) => {
      void r.daemon.intake.sendInput({ chatId, message: 'second one', localId: 'L2' });
      await until(
        () => received(r).some((m) => m.includes('second one')),
        'the agent to hold the second message',
      );
    });
    next.startup.hydrate();
    await until(() => r.attached.length === 2, 'the agent process to be taken over');

    await next.sessionTurns.edit(chatId, 'L2', 'second edited', 'surface-1');
    expect(r.events.filter((e) => e.type === 'chat.queue_refused')).toEqual([]);

    release(r, 'running');
    release(r, 'The');
    await until(
      () => received(r).some((m) => m.includes('second edited')),
      'the edited message to reach the agent',
    );
    expect(received(r).filter((m) => m.includes('second one'))).toHaveLength(1);
    await until(() => next.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
    const ledger = JSON.parse(
      readFileSync(join(r.home, 'chats', chatId, 'session.json'), 'utf8'),
    ) as {
      entries: Array<{ localId: string; turn: { asked?: { message: string } } }>;
    };
    expect(ledger.entries.find((e) => e.localId === 'L2')?.turn.asked?.message).toBe(
      'second edited',
    );
  }, 60_000);
});

describe('a host restart while the agent is idle', () => {
  /** A settled chat whose process the old host kept warm, and the host that replaces it. */
  async function idleChat(r: Rig, send: (chatId: string) => Promise<void>) {
    // The old host keeps every process warm, as releases before machine chats closed at settle did.
    (r.daemon.sessionTurns as unknown as { personsChat: () => boolean }).personsChat = () => true;
    release(r, 'first');
    release(r, 'An');
    const chatId = await r.daemon.spawner.spawn({ folder: r.folder });
    await send(chatId);
    await until(() => r.daemon.chatState.get(chatId)?.activity === 'idle', 'the chat to settle');
    await sleep(300);
    expect(r.daemon.sessionTurns.isOpen(chatId)).toBe(true);
    const before = r.attached.length;
    detachDurableTurns();
    resetDurableTurnsForTest();
    const next = startHost(r);
    r.daemon = next;
    next.startup.hydrate();
    await until(() => r.attached.length > before, 'the agent process to be taken over');
    expect(r.attached.slice(before)).toEqual([true]);
    await sleep(300);
    return { chatId, next };
  }

  it('runs the next message in the mode of the chat when the turn before the restart was held to auto', async () => {
    const r = rig();
    const { chatId, next } = await idleChat(r, async (chatId) => {
      r.daemon.permissionMode.set(chatId, 'bypassPermissions');
      await r.daemon.intake.sendInput({ chatId, message: 'first message', localId: 'M1' });
      await until(() => endedTurns(r) === 1, 'the first turn to end');
      await r.daemon.intake.sendInput({
        chatId,
        message: 'first webhook',
        localId: 'M2',
        restricted: true,
      });
      await until(() => endedTurns(r) === 2, 'the webhook turn to end');
    });
    expect(next.permissionMode.restrictedNow(chatId)).toBe(true);
    release(r, 'after');
    await next.intake.sendInput({ chatId, message: 'after restart', localId: 'M3' });
    await until(() => endedTurns(r) === 3, 'the turn after the restart to end');
    expect(next.permissionMode.restrictedNow(chatId)).toBe(false);
    expect(r.events.filter((e) => e.type === 'chat.error')).toEqual([]);
    // One for each change between ordinary and restricted, and none for the restart.
    expect(processesStarted(r)).toBe(3);
  }, 60_000);

  it("closes a machine chat's process once it is taken over", async () => {
    const r = rig();
    const { chatId, next } = await idleChat(r, (chatId) =>
      r.daemon.intake.sendInput({
        chatId,
        message: 'first job run',
        localId: 'M1',
        origin: 'machine',
      }),
    );
    await until(() => !next.sessionTurns.isOpen(chatId), 'the taken-over process to close');
  }, 60_000);

  it("keeps a person's chat process warm once it is taken over", async () => {
    const r = rig();
    const { chatId, next } = await idleChat(r, (chatId) =>
      r.daemon.intake.sendInput({ chatId, message: 'first hello', localId: 'P1', fromUser: true }),
    );
    expect(next.sessionTurns.isOpen(chatId)).toBe(true);
  }, 60_000);
});
