// spec/04 § Goals — the host half. After each turn settles on a chat with
// an active goal, `maybeEvaluateGoal` judges it via the injected
// `evaluateGoal` dependency: `not_met` resubmits with the reason as guidance,
// `met`/`impossible` clear the goal and record it on `lastGoal`, a run of
// `refused` verdicts trips the deadlock guard (and nothing else stops a goal
// early), and evaluation defers while the chat has a running `patch_watch` task.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { limitError } from './limitErrors.js';
import { fakeAccountService } from '../src/testingAccountService.js';

const silent = pino({ level: 'silent' });
const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));
// A goal turn is real work (meta-store writes, transcript, the pump), so a run of them is waited on
// by its outcome, with a deadline far past any loaded machine, never by sleeping a guessed time.
const SETTLED = { timeout: 15_000 };
const GOALS = { timeout: 20_000 }; // the test's own deadline sits above SETTLED

type GoalVerdict = {
  verdict: 'met' | 'not_met' | 'refused' | 'impossible';
  reason: string;
};
type EvaluateGoal = (input: {
  chatId: string;
  condition: string;
  transcript: string;
  background: string;
  userScope: string;
  agentStatement: string;
  turnsEvaluated: number;
  folder: string;
}) => Promise<GoalVerdict | null>;

/** A backend that replies with plain text, no tool calls, for every turn. */
function textBackend(reply = 'ok'): SdkBackend {
  return {
    async *run() {
      yield { type: 'result', sessionId: 'sess' };
      yield { type: 'assistant', content: reply, sessionId: 'sess' };
    },
  };
}

function setup(
  evaluateGoal: EvaluateGoal | undefined,
  opts: {
    backend?: SdkBackend;
    goalWatchPollMs?: number;
    home?: string;
    logger?: typeof silent;
  } = {},
) {
  const home = opts.home ?? mkdtempSync(join(tmpdir(), 'patch-goaleval-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-goaleval-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: opts.backend ?? textBackend(),
    accountService: fakeAccountService(),
    emit: (e) => events.push(e),
    logger: opts.logger ?? silent,
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
    ...(evaluateGoal ? { evaluateGoal } : {}),
    ...(opts.goalWatchPollMs !== undefined ? { goalWatchPollMs: opts.goalWatchPollMs } : {}),
  });
  return { daemon, folder, events, home };
}

describe('maybeEvaluateGoal — not_met', () => {
  it('resubmits with the evaluator reason as guidance, tagged goalTrigger, and counts the turn', async () => {
    const calls: number[] = [];
    const evaluateGoal: EvaluateGoal = async (input) => {
      calls.push(input.turnsEvaluated);
      // A goal now goes on until it is judged met, so end the loop here the way
      // a failed evaluation does: nothing is resubmitted after the first.
      return calls.length === 1 ? { verdict: 'not_met', reason: 'Tests are still red' } : null;
    };
    const { daemon, folder, events } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);

    expect(calls[0]).toBe(1);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Get the test suite green');
    expect(state?.goalProgress?.lastVerdict).toBe('not_met');
    expect(state?.goalProgress?.lastReason).toBe('Tests are still red');

    const resubmit = [...events]
      .reverse()
      .find(
        (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
          e.type === 'chat.message' && 'goalTrigger' in e && e.goalTrigger !== undefined,
      );
    expect(resubmit).toBeDefined();
    expect(resubmit?.content).toContain('Tests are still red');
    expect(resubmit?.goalTrigger).toEqual({ reason: 'Tests are still red' });
  });
});

describe('maybeEvaluateGoal — turn already running', () => {
  it('does not resubmit a not_met verdict while a turn is running', async () => {
    let releaseVerdict!: (v: GoalVerdict) => void;
    const verdict = new Promise<GoalVerdict>((r) => (releaseVerdict = r));
    let evals = 0;
    // Only the first evaluation is held open; later ones end the loop.
    const evaluateGoal: EvaluateGoal = () => (++evals === 1 ? verdict : Promise.resolve(null));
    let releaseTurn!: () => void;
    const gate = new Promise<void>((r) => (releaseTurn = r));
    let turns = 0;
    const backend: SdkBackend = {
      async *run() {
        turns += 1;
        yield { type: 'result', sessionId: 'sess' };
        if (turns === 2) await gate;
        yield { type: 'assistant', content: 'ok', sessionId: 'sess' };
      },
    };
    const { daemon, folder, events } = setup(evaluateGoal, { backend });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);
    // Judge is still thinking; the user starts another turn meanwhile.
    void daemon.pump.sendInput({ chatId, message: 'more', localId: 'u2' });
    await tick(40);
    expect(daemon.stateEvent.isRunning(chatId)).toBe(true);

    try {
      releaseVerdict({ verdict: 'not_met', reason: 'Tests are still red' });
      await tick(80);
      expect(events.some((e) => e.type === 'chat.message' && 'goalTrigger' in e)).toBe(false);
    } finally {
      releaseTurn();
    }
    await tick(40);
  });
});

describe('maybeEvaluateGoal — met', () => {
  it('clears the goal, records lastGoal, and marks the transcript — no resubmit', async () => {
    const evaluateGoal: EvaluateGoal = async () => ({ verdict: 'met', reason: 'All green' });
    const { daemon, folder, events } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);

    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBeNull();
    expect(state?.goalProgress).toBeNull();
    expect(state?.lastGoal).toMatchObject({
      condition: 'Get the test suite green',
      outcome: 'met',
      reason: 'All green',
      turns: 1,
    });
    // A quiet transcript marker, not a new agent turn.
    const marker = events.find(
      (e) => e.type === 'chat.message' && e.role === 'system' && e.content.includes('All green'),
    );
    expect(marker).toBeDefined();
    // No `not_met` resubmit was sent.
    expect(events.some((e) => e.type === 'chat.message' && 'goalTrigger' in e)).toBe(false);
    // 'met' does not surface the chat — no report was declared.
    expect(state?.declaredStatus).toBeNull();
  });
});

describe('maybeEvaluateGoal — impossible', () => {
  it('clears the goal, records the outcome, and surfaces the chat as needing attention', async () => {
    const evaluateGoal: EvaluateGoal = async () => ({
      verdict: 'impossible',
      reason: 'The target repo was deleted',
    });
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Merge the PR');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);

    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBeNull();
    expect(state?.lastGoal).toMatchObject({
      outcome: 'impossible',
      reason: 'The target repo was deleted',
    });
    expect(state?.declaredStatus?.kind).toBe('report');
    expect(state?.declaredStatus?.text).toContain('The target repo was deleted');
  });
});

describe('maybeEvaluateGoal — relentless until met, stopped only by a deadlock', GOALS, () => {
  it('keeps pushing through turns that use no tools, however many', async () => {
    let n = 0;
    const evaluateGoal: EvaluateGoal = async () => {
      n += 1;
      // The agent only ever replies in text (asking, offering, reporting). The
      // goal goes on until the evaluator says it is met.
      return n >= 8
        ? { verdict: 'met', reason: 'finally done' }
        : { verdict: 'not_met', reason: 'Yes, go ahead' };
    };
    const { daemon, folder } = setup(evaluateGoal, {
      backend: textBackend('Shall I go ahead with the next part?'),
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await vi.waitFor(() => expect(n).toBe(8), { timeout: 10_000 });
    await vi.waitFor(() => expect(daemon.chatState.get(chatId)?.lastGoal?.outcome).toBe('met'), {
      timeout: 10_000,
    });

    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBeNull();
    expect(state?.lastGoal?.outcome).toBe('met');
    expect(state?.declaredStatus).toBeNull();
  });

  it('stops, keeping the goal set, when the agent declines three times running', async () => {
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({
        verdict: 'refused',
        reason: 'It will not run the migration',
      }),
    );
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('I will not do that') });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Run the migration');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await vi.waitFor(
      () => expect(daemon.chatState.get(chatId)?.declaredStatus?.kind).toBe('report'),
      SETTLED,
    );

    expect(evaluateGoal).toHaveBeenCalledTimes(3);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Run the migration');
    expect(state?.declaredStatus?.kind).toBe('report');
    expect(state?.declaredStatus?.text).toContain('deadlocked');
    expect(state?.declaredStatus?.text).toContain('It will not run the migration');
  });

  it('holds the goal when the agent is blocked on the user, and carries on when they reply', async () => {
    let n = 0;
    const evaluateGoal: EvaluateGoal = async () => {
      n += 1;
      return n === 1
        ? { verdict: 'blocked', reason: 'Needs the prod password' }
        : { verdict: 'met', reason: 'deployed' };
    };
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('I need the password') });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Deploy it');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);

    // Held: judged once, not resubmitted, surfaced as a question.
    expect(n).toBe(1);
    let state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Deploy it');
    expect(state?.goalProgress?.waitingOnUser).toBe(true);
    expect(state?.declaredStatus?.kind).toBe('question');
    expect(state?.declaredStatus?.text).toContain('Needs the prod password');

    // The user's reply starts a turn: the hold lifts and the goal is judged again.
    await daemon.pump.sendInput({ chatId, message: 'the password is hunter2', localId: 'u2' });
    await tick(300);
    expect(n).toBe(2);
    state = daemon.chatState.get(chatId);
    expect(state?.goal).toBeNull();
    expect(state?.lastGoal?.outcome).toBe('met');
  });

  it('a goal waiting on a running watch raises no needs-you for the user', async () => {
    let chatId = '';
    let d: ReturnType<typeof setup>['daemon'] | undefined;
    const evaluateGoal: EvaluateGoal = async () => {
      d!.watches.start(chatId, { command: 'sleep 30', description: 'w', timeoutSec: 60 });
      return { verdict: 'blocked', reason: "Waiting on Apple's reply, an outside party" };
    };
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('waiting') });
    d = daemon;
    chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Apple converts the account');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Apple converts the account');
    expect(state?.goalProgress?.waitingOnUser).toBeFalsy();
    expect(state?.declaredStatus ?? null).toBeNull();
    daemon.shutdown();
  });

  it('a goal held by the agent for a stated time resumes when the time passes', async () => {
    let n = 0;
    const evaluateGoal: EvaluateGoal = async () => {
      n += 1;
      return n === 1
        ? { verdict: 'blocked', reason: 'Mac is inside Nightlock hours' }
        : { verdict: 'met', reason: 'tested' };
    };
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('waiting') });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Test on the Mac');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    expect(daemon.chatState.get(chatId)?.goalProgress?.waitingOnUser).toBe(true);

    daemon.goals.holdForUser(chatId, Date.now() + 100);
    expect(daemon.chatState.get(chatId)?.goalProgress?.waitingOnUser).toBe(true);
    await tick(600);
    expect(n).toBe(2);
    expect(daemon.chatState.get(chatId)?.lastGoal?.outcome).toBe('met');
  });

  it('holdGoalForUser does nothing for a chat with no goal', async () => {
    const { daemon, folder } = setup(async () => ({ verdict: 'met', reason: 'x' }));
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    daemon.goals.holdForUser(chatId);
    expect(daemon.chatState.get(chatId)?.goalProgress ?? null).toBeNull();
  });

  it('an impossible verdict whose blocker is only the user is turned into waiting on the user', async () => {
    const evaluateGoal: EvaluateGoal = async (input) =>
      input.reviewImpossible
        ? { verdict: 'blocked', reason: 'Wait until the Mac is outside Nightlock hours' }
        : { verdict: 'impossible', reason: 'The Mac is inside Nightlock hours' };
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('cannot') });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Test on the Mac');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Test on the Mac');
    expect(state?.lastGoal ?? null).toBeNull();
    expect(state?.goalProgress?.waitingOnUser).toBe(true);
    expect(state?.declaredStatus?.text).toContain('Nightlock');
  });

  it('a genuinely impossible goal still ends as impossible after the review', async () => {
    const evaluateGoal: EvaluateGoal = async (input) =>
      input.reviewImpossible
        ? { verdict: 'impossible', reason: 'confirmed' }
        : { verdict: 'impossible', reason: 'The service was shut down' };
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('cannot') });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Use the old service');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBeNull();
    expect(state?.lastGoal?.outcome).toBe('impossible');
  });

  it('an impossible verdict is not acted on when the review gives no answer', async () => {
    const evaluateGoal: EvaluateGoal = async (input) =>
      input.reviewImpossible ? null : { verdict: 'impossible', reason: 'nope' };
    const { daemon, folder } = setup(evaluateGoal, { backend: textBackend('cannot') });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do it');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Do it');
    expect(state?.lastGoal ?? null).toBeNull();
  });

  it('presses on after the first two refusals, resubmitting the reason as guidance', async () => {
    let n = 0;
    const evaluateGoal: EvaluateGoal = async () => {
      n += 1;
      return n <= 2
        ? { verdict: 'refused', reason: 'It declined; do it anyway' }
        : { verdict: 'met', reason: 'done' };
    };
    const { daemon, events, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);

    const resubmits = events.filter(
      (e) =>
        e.type === 'chat.message' && (e as { goalTrigger?: unknown }).goalTrigger !== undefined,
    );
    expect(resubmits).toHaveLength(2);
    expect(daemon.chatState.get(chatId)?.lastGoal?.outcome).toBe('met');
  });

  it('counts only refusals in a row: an agent that goes back to work resets it', async () => {
    const script: GoalVerdict['verdict'][] = [
      'refused',
      'refused',
      'not_met',
      'refused',
      'refused',
      'met',
    ];
    let n = 0;
    const evaluateGoal: EvaluateGoal = async () => ({ verdict: script[n++]!, reason: 'because' });
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await vi.waitFor(
      () => expect(daemon.chatState.get(chatId)?.lastGoal?.outcome).toBe('met'),
      SETTLED,
    );

    expect(n).toBe(6);
    const state = daemon.chatState.get(chatId);
    expect(state?.lastGoal?.outcome).toBe('met');
    expect(state?.declaredStatus).toBeNull();
  });

  it('uses the refusal limit Settings gives', async () => {
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({ verdict: 'refused', reason: 'no' }),
    );
    const { daemon, folder } = setup(evaluateGoal);
    daemon.goals.setRefusalLimit(2);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await vi.waitFor(
      () => expect(daemon.chatState.get(chatId)?.declaredStatus?.kind).toBe('report'),
      SETTLED,
    );

    expect(evaluateGoal).toHaveBeenCalledTimes(2);
    expect(daemon.chatState.get(chatId)?.declaredStatus?.text).toContain('declined 2 times');
  });

  it('a new goal starts the count again', async () => {
    const evaluateGoal: EvaluateGoal = async () => ({ verdict: 'refused', reason: 'no' });
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'First');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await vi.waitFor(
      () => expect(daemon.chatState.get(chatId)?.declaredStatus?.text).toContain('deadlocked'),
      SETTLED,
    );

    await daemon.goals.setGoal(chatId, 'Second');
    expect(daemon.chatState.get(chatId)?.goalRefusalStreak).toBe(0);
  });
});

describe('maybeEvaluateGoal — deferred while patch_watch is running', () => {
  // `WatchScheduler` only notices a process exited on its own resident poll
  // (`DEFAULT_POLL_MS` = 3s, not configurable per-daemon), so this waits out a
  // real one rather than faking it — slow, but it is exercising the real
  // "running" → "exited" transition `watch.count` reads.
  it('skips evaluation while a watch is running and runs it once the watch finishes', async () => {
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({ verdict: 'met', reason: 'done' }),
    );
    const lines: string[] = [];
    const logger = pino({ level: 'warn' }, { write: (l: string) => void lines.push(l) });
    const { daemon, folder } = setup(evaluateGoal, { goalWatchPollMs: 300, logger });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    daemon.watches.start(chatId, {
      command: 'sleep 0.2',
      description: 'a slow background task',
      timeoutSec: 600,
    });

    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(30);
    // The watch is still running — evaluation deferred, not skipped forever.
    expect(evaluateGoal).not.toHaveBeenCalled();
    expect(daemon.goals.pollArmed(chatId)).toBe(true);
    expect(daemon.chatState.get(chatId)?.goal).toBe('Do the thing');
    // The deferral is never silent, and is logged once rather than per poll.
    const deferred = lines.filter((l) => l.includes('goal evaluation deferred'));
    expect(deferred).toHaveLength(1);
    expect(deferred[0]).toContain('patch_watch');

    // Wait for watch.ts's own resident poll to notice the process exited,
    // then this chat's goal-poll to re-check.
    await tick(3800);
    expect(evaluateGoal).toHaveBeenCalled();
    expect(daemon.chatState.get(chatId)?.goal).toBeNull();
  }, 8000);
});

describe('maybeEvaluateGoal — deferred while a one-shot wake is armed', () => {
  it('waits for a pending one-shot wake, but a looping wake does not hold the judge', async () => {
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({ verdict: 'met', reason: 'done' }),
    );
    const { daemon, folder } = setup(evaluateGoal, { goalWatchPollMs: 5_000 });
    const oneShot = await daemon.spawner.spawn({ folder });
    const looping = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(oneShot, 'Do the thing');
    await daemon.goals.setGoal(looping, 'Do the thing');
    daemon.wakes.schedule(oneShot, { in: '1h', message: 'check back' });
    daemon.wakes.schedule(looping, { in: '1h', every: '1h', message: 'check back' });

    await daemon.pump.sendInput({ chatId: oneShot, message: 'go', localId: 'u1' });
    await daemon.pump.sendInput({ chatId: looping, message: 'go', localId: 'u2' });
    await tick(80);

    expect(evaluateGoal).toHaveBeenCalledTimes(1);
    expect(daemon.chatState.get(oneShot)?.goal).toBe('Do the thing');
    expect(daemon.goals.pollArmed(oneShot)).toBe(true);
    expect(daemon.chatState.get(looping)?.goal).toBeNull();
    daemon.shutdown();
  });
});

describe('maybeEvaluateGoal — deferred on a watch across a host restart', () => {
  it('re-arms the deferral poll on boot so the goal is judged once the watch finishes', async () => {
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({ verdict: 'met', reason: 'done' }),
    );
    const first = setup(evaluateGoal, { goalWatchPollMs: 300 });
    const chatId = await first.daemon.spawner.spawn({ folder: first.folder });
    await tick();
    await first.daemon.goals.setGoal(chatId, 'Do the thing');
    first.daemon.watches.start(chatId, {
      command: 'sleep 1.5',
      description: 'a slow background task',
      timeoutSec: 600,
    });
    await first.daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(30);
    expect(evaluateGoal).not.toHaveBeenCalled();
    // Host restart: the in-memory poll timer is gone, the watch record is not.
    first.daemon.shutdown();

    const second = setup(evaluateGoal, { goalWatchPollMs: 300, home: first.home });
    second.daemon.startup.hydrate();
    expect(second.daemon.chatState.get(chatId)?.goal).toBe('Do the thing');
    expect(second.daemon.goals.pollArmed(chatId)).toBe(true);

    await tick(4500);
    expect(evaluateGoal).toHaveBeenCalled();
    second.daemon.shutdown();
  }, 10000);
});

describe('maybeEvaluateGoal — background state handed to the judge', () => {
  it('says plainly that nothing is running when nothing is', async () => {
    const seen: string[] = [];
    const evaluateGoal = vi.fn(async (i: { background: string }): Promise<GoalVerdict> => {
      seen.push(i.background);
      return { verdict: 'met', reason: 'done' };
    });
    const { daemon, folder } = setup(evaluateGoal as never, { goalWatchPollMs: 50 });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    expect(seen[0]).toContain('No background tasks or monitors');
  });
});

describe('maybeEvaluateGoal — patch_delegate', () => {
  // A parent whose delegate is still running has not finished its goal: the
  // delegate's result is the work it is waiting on. Judging it now would call
  // an idle parent "done" (or stalled) while the real work is in flight.
  it('skips evaluation while a delegate is running and runs it once the delegate has delivered', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const backend: SdkBackend = {
      async *run(o) {
        // A delegate's result ends its turn, so its slow work comes before it.
        if (o.prompt.includes('slow-delegate-work')) await gate;
        yield { type: 'assistant', content: 'ok', sessionId: 'sess' };
        yield { type: 'result', sessionId: 'sess' };
      },
    };
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({ verdict: 'met', reason: 'done' }),
    );
    const { daemon, folder } = setup(evaluateGoal, { backend, goalWatchPollMs: 50 });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.delegates.create({ parentChatId: chatId, prompt: 'slow-delegate-work' });

    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(150);
    expect(evaluateGoal).not.toHaveBeenCalled();
    expect(daemon.goals.pollArmed(chatId)).toBe(true);
    expect(daemon.chatState.get(chatId)?.goal).toBe('Do the thing');

    release();
    await tick(600);
    expect(evaluateGoal).toHaveBeenCalled();
    expect(daemon.chatState.get(chatId)?.goal).toBeNull();
  });
});

describe('maybeEvaluateGoal — provider-agnostic', () => {
  it('judges a Codex-model chat the same way as a Claude chat', async () => {
    const seen: string[] = [];
    const evaluateGoal: EvaluateGoal = async (input) => {
      seen.push(input.chatId);
      return { verdict: 'met', reason: 'done' };
    };
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder, model: 'openai/gpt-5-codex' });
    await tick();
    await daemon.goals.setGoal(chatId, 'Ship it');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);

    expect(seen).toEqual([chatId]);
    expect(daemon.chatState.get(chatId)?.goal).toBeNull();
  });
});

describe('maybeEvaluateGoal — pauses on a usage limit and resumes', () => {
  it('a not_met resubmit that hits a usage limit keeps the goal set, and resuming carries it through', async () => {
    // Call 1: the user's own turn (not_met -> triggers a resubmit).
    // Call 2: the goalTrigger resubmit — hits a usage limit, never settles.
    // Call 3: the SAME resubmit, re-sent after a manual resume — succeeds, met.
    let call = 0;
    const backend: SdkBackend = {
      async *run() {
        call += 1;
        if (call === 2) throw limitError('API Error: 429 (too many requests)');
        yield { type: 'result', sessionId: 'sess' };
        yield { type: 'assistant', content: 'ok', sessionId: 'sess' };
      },
    };
    let evalCalls = 0;
    const evaluateGoal: EvaluateGoal = async () => {
      evalCalls += 1;
      return evalCalls >= 2
        ? { verdict: 'met', reason: 'All done' }
        : { verdict: 'not_met', reason: 'Keep going' };
    };
    const { daemon, folder } = setup(evaluateGoal, { backend });
    daemon.parks.setLimitBehaviour('other_account');
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Finish the job');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);

    // The resubmit hit the limit — paused, not erroring the goal away.
    let state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Finish the job');
    expect(evalCalls).toBe(1);
    expect(state?.activity).toBe('errored');
    expect(state?.status).not.toBe('errored');

    // Resume: the same resubmit goes through, settles, and this time it's met.
    expect(daemon.parks.resumeNow(chatId)).toBe(true);
    await tick(80);
    state = daemon.chatState.get(chatId);
    expect(state?.goal).toBeNull();
    expect(state?.lastGoal).toMatchObject({ outcome: 'met', reason: 'All done' });
  });
});

describe('setGoal', () => {
  it('starts fresh progress counters on a new goal and drops them on clear', async () => {
    const { daemon, folder } = setup(undefined);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();

    await daemon.goals.setGoal(chatId, 'first goal');
    expect(daemon.chatState.get(chatId)?.goalProgress).toMatchObject({
      turnsEvaluated: 0,
      tokensSpent: 0,
      lastVerdict: null,
    });

    await daemon.goals.setGoal(chatId, null);
    expect(daemon.chatState.get(chatId)?.goalProgress).toBeNull();
  });
});

describe('goal paused by a user stop', () => {
  /** A backend whose turn hangs until the host aborts it, like a long-running turn. */
  function hangingBackend(): SdkBackend {
    return {
      async *run(opts) {
        yield { type: 'result', sessionId: 'sess' };
        await new Promise<void>((resolve) => {
          opts.abortController.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        throw new Error('aborted');
      },
    };
  }

  it('marks the goal paused when the user stops a turn, without judging it', async () => {
    const evaluateGoal = vi.fn<EvaluateGoal>(async () => null);
    const { daemon, folder, events } = setup(evaluateGoal, { backend: hangingBackend() });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    expect(daemon.stateEvent.build(chatId)?.goalProgress?.pausedByStop).toBeFalsy();
    const inputP = daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick();
    await daemon.stopChat(chatId, 'user');
    await inputP;
    await tick();

    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Get the test suite green');
    expect(daemon.stateEvent.build(chatId)?.goalProgress?.pausedByStop).toBe(true);
    expect(evaluateGoal).not.toHaveBeenCalled();
    const last = [...events].reverse().find((e) => e.type === 'chat.state');
    expect((last as { goalProgress?: { pausedByStop?: boolean } }).goalProgress?.pausedByStop).toBe(
      true,
    );
  });

  it('drops a not_met verdict that lands after the user stopped an idle chat', async () => {
    let releaseVerdict!: (v: GoalVerdict) => void;
    const verdict = new Promise<GoalVerdict>((r) => (releaseVerdict = r));
    const evaluateGoal: EvaluateGoal = () => verdict;
    const backend: SdkBackend = {
      async *run() {
        yield { type: 'result', sessionId: 'sess' };
        yield { type: 'assistant', content: 'ok', sessionId: 'sess' };
      },
    };
    const { daemon, folder, events } = setup(evaluateGoal, { backend });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(80);
    // The turn is over and the judge is still thinking: the user presses Stop.
    await daemon.stopChat(chatId, 'user');
    expect(daemon.stateEvent.build(chatId)?.goalProgress?.pausedByStop).toBe(true);
    releaseVerdict({ verdict: 'not_met', reason: 'Tests are still red' });
    await tick(80);
    const resubmit = events.find((e) => e.type === 'chat.message' && 'goalTrigger' in e);
    expect(resubmit).toBeUndefined();
    expect(daemon.stateEvent.isRunning(chatId)).toBe(false);
  });

  it('un-pauses when the next turn starts', async () => {
    let n = 0;
    const backend: SdkBackend = {
      async *run(opts) {
        yield { type: 'result', sessionId: 'sess' };
        if (++n === 1) {
          await new Promise<void>((r) =>
            opts.abortController.signal.addEventListener('abort', () => r(), { once: true }),
          );
          throw new Error('aborted');
        }
        yield { type: 'assistant', content: 'ok', sessionId: 'sess' };
      },
    };
    const { daemon, folder } = setup(async () => null, { backend });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    const p = daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick();
    await daemon.stopChat(chatId, 'user');
    await p;
    expect(daemon.stateEvent.build(chatId)?.goalProgress?.pausedByStop).toBe(true);
    await daemon.pump.sendInput({ chatId, message: 'carry on', localId: 'u2' });
    expect(daemon.stateEvent.build(chatId)?.goalProgress?.pausedByStop).toBeFalsy();
  });
});

describe('maybeEvaluateGoal — a judge that cannot answer', () => {
  it('tells the user once it has failed two turns running, and keeps the goal set', async () => {
    let n = 0;
    const evaluateGoal: EvaluateGoal = async () => {
      n += 1;
      return null;
    };
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Ship it');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(300);
    expect(daemon.chatState.get(chatId)?.declaredStatus?.text ?? '').not.toContain(
      'not being checked',
    );

    await daemon.pump.sendInput({ chatId, message: 'again', localId: 'u2' });
    await tick(300);
    expect(n).toBe(2);
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Ship it');
    expect(state?.declaredStatus?.text).toContain('Goal is not being checked');
  });
});

describe('maybeEvaluateGoal — default check-in', () => {
  it('gives a goal a 2-hour check-in unless told otherwise, and null opts out', async () => {
    const { daemon, folder } = setup(undefined);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Ship it');
    expect(daemon.chatState.get(chatId)?.goalCheckInEvery).toEqual({ unit: 'minutes', n: 120 });
    await daemon.goals.setGoal(chatId, 'Ship it', { checkInEvery: null });
    expect(daemon.chatState.get(chatId)?.goalCheckInEvery).toBeNull();
  });

  it('judges the goal once the check-in is due even though a watch never ends', async () => {
    const evaluateGoal = vi.fn(
      async (): Promise<GoalVerdict> => ({ verdict: 'met', reason: 'done' }),
    );
    const { daemon, folder } = setup(evaluateGoal, { goalWatchPollMs: 200 });
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    daemon.watches.start(chatId, {
      command: 'sleep 5',
      description: 'a watcher that never ends',
      timeoutSec: 86_400,
    });
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await tick(100);
    expect(evaluateGoal).not.toHaveBeenCalled();

    const st = daemon.chatState.get(chatId);
    if (st) st.goalCheckInLastAt -= 121 * 60_000;
    await tick(600);
    expect(evaluateGoal).toHaveBeenCalled();
    expect(daemon.chatState.get(chatId)?.goal).toBeNull();
  }, 8000);

  it('keeps the check-in clock across a host restart', async () => {
    const first = setup(undefined);
    const chatId = await first.daemon.spawner.spawn({ folder: first.folder });
    await tick();
    await first.daemon.goals.setGoal(chatId, 'Ship it');
    const before = first.daemon.chatState.get(chatId)?.goalCheckInLastAt;
    const remindBefore = first.daemon.chatState.get(chatId)?.goalReminderLastAt;
    expect(before).toBeGreaterThan(0);
    await tick(40);
    first.daemon.shutdown();

    const second = setup(undefined, { home: first.home });
    second.daemon.startup.hydrate();
    expect(second.daemon.chatState.get(chatId)?.goalCheckInLastAt).toBe(before);
    expect(second.daemon.chatState.get(chatId)?.goalReminderLastAt).toBe(remindBefore);
    second.daemon.shutdown();
  });
});

describe('goal judge — background work and snooze', () => {
  it('lists a running watch as running, never as absent', async () => {
    const evaluateGoal: EvaluateGoal = async () => ({ verdict: 'met', reason: 'done' });
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    daemon.watches.start(chatId, {
      command: 'sleep 5',
      description: 'waiting on Apple',
      timeoutSec: 600,
    });
    const text = daemon.goalJudge.build(chatId, 'goal').background;
    expect(text).toContain('RUNNING watch: waiting on Apple');
    expect(text).not.toContain('No background task is running now');
    daemon.shutdown();
  });

  it('a progress note does not touch a snoozed chat', async () => {
    const evaluateGoal: EvaluateGoal = async () => ({ verdict: 'met', reason: 'done' });
    const { daemon, folder } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Do the thing');
    await daemon.snooze.set(chatId, Date.now() + 3_600_000);
    const before = daemon.chatState.get(chatId)!.lastUpdated;
    await daemon.lifecycle.declareStatus(chatId, 'report', 'Goal check-in: off track', {
      keepSnoozed: true,
    });
    const after = daemon.chatState.get(chatId)!;
    expect(after.snoozedUntil).not.toBeNull();
    expect(after.declaredStatus?.text).toContain('off track');
    expect(before).toBeLessThanOrEqual(after.lastUpdated);
    daemon.shutdown();
  });
});

describe('maybeEvaluateGoal — a ruling overtaken by a newer turn', () => {
  it('drops the ruling on an older turn once a later turn has settled and is being judged', async () => {
    const releases: Array<(v: GoalVerdict | null) => void> = [];
    const evaluateGoal: EvaluateGoal = () =>
      new Promise<GoalVerdict | null>((r) => releases.push(r));
    const { daemon, folder, events } = setup(evaluateGoal);
    const chatId = await daemon.spawner.spawn({ folder });
    await tick();
    await daemon.goals.setGoal(chatId, 'Get the test suite green');
    await daemon.pump.sendInput({ chatId, message: 'go', localId: 'u1' });
    await vi.waitFor(() => expect(releases).toHaveLength(1), SETTLED);
    // While the judge thinks about turn 1, the user's next turn runs and settles.
    await daemon.pump.sendInput({ chatId, message: 'more', localId: 'u2' });
    await vi.waitFor(() => expect(releases).toHaveLength(2), SETTLED);

    const nudges = () =>
      events.filter(
        (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
          e.type === 'chat.message' && 'goalTrigger' in e && e.goalTrigger !== undefined,
      );
    releases[0]!({ verdict: 'not_met', reason: 'stale: about turn 1' });
    await tick(80);
    expect(nudges()).toHaveLength(0);

    releases[1]!({ verdict: 'not_met', reason: 'fresh: about turn 2' });
    await vi.waitFor(() => expect(nudges()).toHaveLength(1), SETTLED);
    expect(nudges()[0]?.goalTrigger).toEqual({ reason: 'fresh: about turn 2' });
    // The nudge's own turn settles and is judged; end the loop there.
    await vi.waitFor(() => expect(releases).toHaveLength(3), SETTLED);
    releases[2]!(null);
    expect(daemon.chatState.get(chatId)?.goalProgress?.lastReason).toBe('fresh: about turn 2');
  });
});
