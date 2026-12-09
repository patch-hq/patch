// "Snooze → Until complete" (spec/04 § Snooze): the chat leaves the list and
// comes back on its own once its work is done — turn returned and no goal left.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const T0 = 1_700_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function gated() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const backend: SdkBackend = {
    run: async function* () {
      await gate;
      yield { type: 'assistant', content: 'ok', sessionId: 's' };
      yield { type: 'result', sessionId: 's' };
    },
  };
  return { backend, release };
}

function setup(
  backend: SdkBackend,
  home?: string,
  evaluateGoal?: unknown,
  extra: Record<string, unknown> = {},
  emit: (e: unknown) => void = () => {},
) {
  const h = home ?? mkdtempSync(join(tmpdir(), 'patch-snzc-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-snzc-f-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(h);
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: backend,
    accountService: fakeAccountService(),
    emit: emit as never,
    logger: pino({ level: 'silent' }),
    now: () => T0,
    generateChatId: () => `chat-${++id}`,
    ...(evaluateGoal ? { evaluateGoal: evaluateGoal as never } : {}),
    ...extra,
  });
  return { daemon, folder, metaStore, home: h };
}

describe('Snooze until complete', () => {
  it('stays snoozed while the turn runs and wakes when it returns', async () => {
    const { backend, release } = gated();
    const { daemon, folder, metaStore } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    const turn = daemon.pump.sendInput({
      chatId: id,
      message: 'go',
      localId: 'L1',
      origin: 'user',
    });
    await sleep(20);
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    await sleep(40);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    expect(daemon.listWithFilter().some((c) => c.chatId === id)).toBe(false);

    release();
    await turn;
    await sleep(80);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    expect(metaStore.read(id)?.snoozedUntil).toBe(null);
    expect(daemon.listWithFilter().some((c) => c.chatId === id)).toBe(true);
    const rec = daemon.chatState.get(id)!.snoozeRecords.at(-1)!;
    expect(rec.outcome.kind).toBe('finished');
    expect(rec.endedAt).not.toBe(null);
    daemon.shutdown();
  });

  it('stays snoozed after a turn returns while a goal is still open, wakes when it clears', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await daemon.goals.setGoal(id, 'ship it');
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    release();
    await daemon.pump.sendInput({ chatId: id, message: 'go', localId: 'L1', origin: 'user' });
    await sleep(80);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    await daemon.goals.setGoal(id, null);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('stays snoozed between goals of a sequence, wakes when the last one is met', async () => {
    const { backend, release } = gated();
    release();
    const { daemon, folder } = setup(backend, undefined, async (i) =>
      i.condition === 'Third' ? null : { verdict: 'met', reason: 'done' },
    );
    const id = await daemon.spawner.spawn({ folder });
    await daemon.goals.setGoal(id, 'First', { then: ['Second', 'Third'] });
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    const seen: Array<number | null> = [];
    daemon.chatState.get(id);
    await daemon.pump.sendInput({ chatId: id, message: 'go', localId: 'L1', origin: 'user' });
    await sleep(200);
    seen.push(daemon.chatState.get(id)?.snoozedUntil ?? null);
    expect(daemon.chatState.get(id)?.goal).toBe('Third');
    expect(seen).toEqual([SNOOZE_UNTIL_COMPLETE]);
    await daemon.goals.setGoal(id, null);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('a question wakes a snoozed goal chat, and answering it puts the chat back to sleep', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await daemon.goals.setGoal(id, 'ship it');
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    await daemon.lifecycle.declareStatus(id, 'question', 'Which account should I use?');
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    expect(daemon.listWithFilter().some((c) => c.chatId === id)).toBe(true);
    release();
    await daemon.pump.sendInput({
      chatId: id,
      message: 'the work one',
      localId: 'L1',
      origin: 'user',
    });
    await sleep(80);
    expect(daemon.chatState.get(id)?.declaredStatus).toBe(null);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    expect(daemon.listWithFilter().some((c) => c.chatId === id)).toBe(false);
    await daemon.goals.setGoal(id, null);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('a report wakes a snoozed chat that still has work', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await daemon.goals.setGoal(id, 'ship it');
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    await daemon.lifecycle.declareStatus(id, 'report', 'Reply arrived');
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    release();
    daemon.shutdown();
  });

  it('a running patch_watch alone is not work to wait for', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    const rec = daemon.watches.start(id, { command: 'sleep 30', description: 'w', timeoutSec: 60 });
    await expect(daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE)).rejects.toThrow(
      /nothing to wait for/,
    );
    daemon.watches.stop(id, rec.taskId);
    daemon.shutdown();
  });

  it('a watch ending leaves a hidden chat hidden', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await daemon.lifecycle.setHidden(id, true);
    daemon.watches.start(id, { command: 'sleep 1', description: 'w', timeoutSec: 60 });
    await sleep(6000);
    expect(daemon.chatState.get(id)?.hidden).toBe(true);
    daemon.shutdown();
  }, 20_000);

  it('the goal-blocked question is cleared when the goal runs again', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await daemon.goals.setGoal(id, 'ship it');
    daemon.goals.holdForUser(id);
    await daemon.lifecycle.declareStatus(id, 'question', 'Goal waiting on you: Apple');
    release();
    await daemon.pump.sendInput({ chatId: id, message: 'tick', localId: 'M1', origin: 'machine' });
    await sleep(40);
    const st = daemon.chatState.get(id)!;
    expect(st.declaredStatus).toBe(null);
    expect(st.goalProgress?.waitingOnUser).toBe(false);
    daemon.shutdown();
  });

  it('stays snoozed through a one-shot wake and wakes when the wake is cancelled', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    daemon.wakes.schedule(id, { in: '1h', message: 'check again' });
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    daemon.wakes.cancel(id);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('a chat already waiting on the user when snoozed stays snoozed until a new stop', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await daemon.goals.setGoal(id, 'wait for Apple');
    await daemon.lifecycle.declareStatus(id, 'question', 'waiting on Apple');
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    await sleep(40);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    await daemon.goals.setGoal(id, null);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('refuses a chat whose only wake is a loop', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    daemon.wakes.schedule(id, { in: '1h', every: '1h', message: 'tick' });
    await expect(daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE)).rejects.toThrow(
      /nothing to wait for/,
    );
    daemon.shutdown();
  });

  it('a project snooze waits for the whole set: an idle chat joins and all wake together', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend);
    const busy = await daemon.spawner.spawn({ folder });
    const idle = await daemon.spawner.spawn({ folder });
    const turn = daemon.pump.sendInput({
      chatId: busy,
      message: 'go',
      localId: 'L1',
      origin: 'user',
    });
    await sleep(20);
    const opts = { setId: 'set-p', waitForSet: true };
    await daemon.snooze.set(busy, SNOOZE_UNTIL_COMPLETE, opts);
    await daemon.snooze.set(idle, SNOOZE_UNTIL_COMPLETE, opts);
    await sleep(40);
    expect(daemon.chatState.get(idle)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    release();
    await turn;
    await sleep(80);
    expect(daemon.chatState.get(busy)?.snoozedUntil).toBe(null);
    expect(daemon.chatState.get(idle)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('a project snooze with no chat that has work is refused', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const idle = await daemon.spawner.spawn({ folder });
    await expect(
      daemon.snooze.set(idle, SNOOZE_UNTIL_COMPLETE, { setId: 'set-p', waitForSet: true }),
    ).rejects.toThrow(/nothing to wait for/);
    daemon.shutdown();
  });

  it('refuses a chat with nothing running and no goal', async () => {
    const { backend } = gated();
    const { daemon, folder } = setup(backend);
    const id = await daemon.spawner.spawn({ folder });
    await expect(daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE)).rejects.toThrow(
      /nothing to wait for/,
    );
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('a host restart leaves the snooze alone even when nothing is left to resume', async () => {
    const { backend } = gated();
    const first = setup(backend);
    const id = await first.daemon.spawner.spawn({ folder: first.folder });
    await first.daemon.goals.setGoal(id, 'ship it');
    await first.daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    first.daemon.shutdown();
    const second = setup(backend, first.home);
    second.daemon.startup.hydrate();
    expect(second.daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    second.daemon.shutdown();
  });

  it('a host restart keeps a goal chat snoozed while its watch is still running', async () => {
    const { backend } = gated();
    const first = setup(backend);
    const id = await first.daemon.spawner.spawn({ folder: first.folder });
    await first.daemon.goals.setGoal(id, 'wait for Apple');
    const rec = first.daemon.watches.start(id, {
      command: 'sleep 30',
      description: 'w',
      timeoutSec: 60,
    });
    await first.daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    first.daemon.shutdown();
    const second = setup(backend, first.home);
    second.daemon.startup.hydrate();
    expect(second.daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    second.daemon.watches.stop(id, rec.taskId);
    second.daemon.shutdown();
  });

  it('a host restart keeps it while the turn is interrupted and continued, then wakes when that returns', async () => {
    const first = gated();
    const a = setup(first.backend);
    const id = await a.daemon.spawner.spawn({ folder: a.folder });
    void a.daemon.pump.sendInput({ chatId: id, message: 'go', localId: 'L1', origin: 'user' });
    await sleep(20);
    await a.daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    // No shutdown(): a killed host is what leaves the turn owed in meta.json.

    const second = gated();
    const b = setup(second.backend, a.home);
    b.daemon.startup.hydrate();
    await sleep(40);
    expect(b.daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    expect(b.metaStore.read(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);

    // The cut-off turn comes back when it is continued (spec/12 § Continue).
    await b.daemon.continueChat(id);
    await sleep(20);
    second.release();
    await sleep(60);
    expect(b.daemon.chatState.get(id)?.snoozedUntil ?? null).toBe(null);
    b.daemon.shutdown();
    first.release();
    a.daemon.shutdown();
  });

  it('a turn that errors while the host is going down does not end it', async () => {
    const failing: SdkBackend = {
      run: async function* () {
        await sleep(30);
        throw new Error('claude process exited');
      },
    };
    const { daemon, folder, metaStore } = setup(failing);
    const id = await daemon.spawner.spawn({ folder });
    void daemon.pump.sendInput({ chatId: id, message: 'go', localId: 'L1', origin: 'user' });
    await sleep(10);
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    daemon.beginShutdown();
    await sleep(120);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    expect(metaStore.read(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    daemon.shutdown();
  });

  it('stays snoozed while a delegated agent is still running, and wakes once all agents are done', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend);
    const parent = await daemon.spawner.spawn({ folder });
    // The parent itself is idle; only its agent has work in flight.
    const { id: agent } = await daemon.delegates.create({
      parentChatId: parent,
      prompt: 'research',
    });
    await sleep(20);
    expect(daemon.chatState.get(agent)?.subagent?.outcome).toBeUndefined();

    await daemon.snooze.set(parent, SNOOZE_UNTIL_COMPLETE);
    await sleep(60);
    expect(daemon.chatState.get(parent)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);

    release();
    await sleep(300);
    expect(daemon.chatState.get(agent)?.subagent?.outcome).toBe('done');
    expect(daemon.chatState.get(parent)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('snoozes on a running turn without drafting a goal, and wakes when it returns', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend, undefined, undefined, {
      draftGoal: async () => {
        throw new Error('must not draft');
      },
    });
    const id = await daemon.spawner.spawn({ folder });
    daemon.chatState.pushMessage(id, { role: 'user', content: 'go', seq: 1, ts: T0 });
    const turn = daemon.pump.sendInput({
      chatId: id,
      message: 'go',
      localId: 'L1',
      origin: 'user',
    });
    await sleep(20);
    await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
    expect(daemon.chatState.get(id)?.goal).toBe(null);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
    release();
    await turn;
    await sleep(80);
    expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  it('snoozes on running agents without drafting a goal, and wakes once they are done', async () => {
    const { backend, release } = gated();
    const { daemon, folder } = setup(backend, undefined, undefined, {
      draftGoal: async () => {
        throw new Error('must not draft');
      },
    });
    const parent = await daemon.spawner.spawn({ folder });
    // A conversation to draft from, but the running agent is what it waits for.
    daemon.chatState.pushMessage(parent, { role: 'user', content: 'research it', seq: 1, ts: T0 });
    const { id: agent } = await daemon.delegates.create({
      parentChatId: parent,
      prompt: 'research',
    });
    await sleep(20);
    expect(daemon.chatState.get(agent)?.subagent?.outcome).toBeUndefined();

    await daemon.snooze.set(parent, SNOOZE_UNTIL_COMPLETE);
    await sleep(60);
    expect(daemon.chatState.get(parent)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);

    release();
    await sleep(300);
    expect(daemon.chatState.get(agent)?.subagent?.outcome).toBe('done');
    expect(daemon.chatState.get(parent)?.snoozedUntil).toBe(null);
    daemon.shutdown();
  });

  describe('until done: held by a goal', () => {
    it('drafts a goal for a chat that has none, and sets it without sending a turn', async () => {
      const { backend } = gated();
      const drafts: string[] = [];
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async (i: { chatId: string }) => {
          drafts.push(i.chatId);
          return 'Get the quote and bring Tom the decision';
        },
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      daemon.watches.start(id, { command: 'sleep 30', description: 'w', timeoutSec: 60 });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      expect(drafts).toEqual([id]);
      expect(daemon.chatState.get(id)?.goal).toBe('Get the quote and bring Tom the decision');
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
      daemon.shutdown();
    });

    it('drafts a goal for an idle chat with nothing running, and snoozes on it', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => 'Finish the refactor',
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'refactor it', seq: 1, ts: T0 });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      expect(daemon.chatState.get(id)?.goal).toBe('Finish the refactor');
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
      daemon.shutdown();
    });

    it('offers a draft without setting a goal or a snooze', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => 'Finish the refactor',
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'refactor it', seq: 1, ts: T0 });
      await expect(daemon.snooze.draftGoalText(id)).resolves.toBe('Finish the refactor');
      expect(daemon.chatState.get(id)?.goal).toBe(null);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
      daemon.shutdown();
    });

    it('says so when there is no conversation to draft a goal from', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => 'x',
      });
      const id = await daemon.spawner.spawn({ folder });
      await expect(daemon.snooze.draftGoalText(id)).rejects.toThrow(/no conversation/);
      daemon.shutdown();
    });

    it('keeps a goal the chat already has', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => {
          throw new Error('must not draft');
        },
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      await daemon.goals.setGoal(id, 'ship it');
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      expect(daemon.chatState.get(id)?.goal).toBe('ship it');
      daemon.shutdown();
    });

    it('snoozes without a goal when the chat has no conversation to draft from', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => {
          throw new Error('must not draft');
        },
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.wakes.schedule(id, { in: '1h', message: 'check again' });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      expect(daemon.chatState.get(id)?.goal).toBe(null);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
      daemon.shutdown();
    });

    it('refuses the snooze when no goal can be drafted', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => null,
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      daemon.watches.start(id, { command: 'sleep 30', description: 'w', timeoutSec: 60 });
      await expect(daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE)).rejects.toThrow(/draft a goal/);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
      daemon.shutdown();
    });

    it('a watch finishing does not end it: the goal is still open', async () => {
      const { backend } = gated();
      const { daemon, folder } = setup(backend, undefined, undefined, {
        draftGoal: async () => 'Get the quote',
      });
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      const rec = daemon.watches.start(id, {
        command: 'sleep 30',
        description: 'w',
        timeoutSec: 60,
      });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      daemon.watches.stop(id, rec.taskId);
      await sleep(300);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
      daemon.shutdown();
    });

    it('comes back and notifies when nothing is left that could wake it', async () => {
      const { backend } = gated();
      const events: Array<{ type?: string; message?: string }> = [];
      const { daemon, folder } = setup(
        backend,
        undefined,
        undefined,
        { draftGoal: async () => 'Get the quote', snoozeStrandedGraceMs: 150 },
        (e) => events.push(e as never),
      );
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      const rec = daemon.watches.start(id, {
        command: 'sleep 30',
        description: 'w',
        timeoutSec: 60,
      });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      daemon.watches.stop(id, rec.taskId);
      await sleep(600);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
      expect(events.some((e) => e.type === 'notify' && /is back/.test(e.message ?? ''))).toBe(true);
      daemon.shutdown();
    });

    it('comes back and notifies when the time limit is reached', async () => {
      const { backend } = gated();
      const t0 = Date.now();
      const events: Array<{ type?: string; message?: string }> = [];
      const { daemon, folder } = setup(
        backend,
        undefined,
        undefined,
        {
          draftGoal: async () => 'Get the quote',
          snoozeUntilDoneLimitMs: 100,
          snoozeStrandedGraceMs: 10_000,
          now: () => T0 + (Date.now() - t0),
        },
        (e) => events.push(e as never),
      );
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      const rec = daemon.watches.start(id, {
        command: 'sleep 30',
        description: 'w',
        timeoutSec: 60,
      });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      daemon.watches.stop(id, rec.taskId);
      await sleep(400);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(null);
      expect(
        events.some((e) => e.type === 'notify' && /ran out of time/.test(e.message ?? '')),
      ).toBe(true);
      daemon.shutdown();
    });

    it('stays snoozed past the time limit while a watch is listening for an outside party', async () => {
      const { backend } = gated();
      const t0 = Date.now();
      const events: Array<{ type?: string; message?: string }> = [];
      const { daemon, folder } = setup(
        backend,
        undefined,
        undefined,
        {
          draftGoal: async () => 'Get the quote',
          snoozeUntilDoneLimitMs: 100,
          now: () => T0 + (Date.now() - t0),
        },
        (e) => events.push(e as never),
      );
      const id = await daemon.spawner.spawn({ folder });
      daemon.chatState.pushMessage(id, { role: 'user', content: 'get the quote', seq: 1, ts: T0 });
      daemon.watches.start(id, { command: 'sleep 30', description: 'w', timeoutSec: 60 });
      await daemon.snooze.set(id, SNOOZE_UNTIL_COMPLETE);
      await sleep(400);
      expect(daemon.chatState.get(id)?.snoozedUntil).toBe(SNOOZE_UNTIL_COMPLETE);
      expect(events.some((e) => e.type === 'notify')).toBe(false);
      daemon.shutdown();
    });
  });
});
