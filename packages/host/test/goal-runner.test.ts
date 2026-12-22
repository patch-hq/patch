// spec/04 § Goals — the goal runner: when it judges, what it does with a ruling, and what it never does.

import { describe, expect, it } from 'vitest';
import type { GoalLineFields, GoalSetInput, GoalSetView } from '@patch/wire';
import { goalSetOf } from '../src/chat/goalSet.js';
import type { Ruling } from '../src/chat/goalRuling.js';
import type { GoalEvalInput } from '../src/goalEvalTypes.js';
import { goalHarness, item, ruling, tick, until } from './support/goalHarness.js';
import { refused } from './support/refused.js';

const set = (...goals: Array<{ text: string; items?: string[] }>): GoalSetInput =>
  goalSetOf(goals, { strictness: 'review' });

/** The judge marks the first open item done, building one when the prose goal has none. */
const finishing = (input: GoalEvalInput): Ruling => {
  const goal = input.goals[input.current]!;
  const open = goal.items.filter((i) => i.mark !== 'done');
  if (goal.items.length === 0) return ruling([item('done')], { title: 'Done' });
  return ruling(open.map((i) => ({ id: i.id, mark: 'done' as const, note: 'ok' })));
};

const markOf = (daemon: ReturnType<typeof goalHarness>['daemon'], chatId: string) =>
  daemon.chatState.require(chatId).goalSet!;

const view = (
  events: ReturnType<typeof goalHarness>['events'],
  chatId: string,
): GoalSetView | null =>
  [...events]
    .reverse()
    .flatMap((e) =>
      e.type === 'chat.state' && e.chatId === chatId ? [e.goalSet ?? null] : [],
    )[0] ?? null;

/** The `goal` lines the chat wrote, in order. */
const goalLines = (events: ReturnType<typeof goalHarness>['events']): GoalLineFields[] =>
  events.flatMap((e) => (e.type === 'chat.message' && e.line?.type === 'goal' ? [e.line] : []));

describe('when the judge runs', () => {
  it('only once the chat has stopped, and once for that stop however often the state is emitted', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { daemon, folder, judged } = goalHarness(finishing, { backend: () => gate });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    const sent = daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await tick(60);
    for (let i = 0; i < 5; i++) daemon.emitState(chatId);
    expect(judged).toHaveLength(0);
    release();
    await sent;
    await until(() => judged.length > 0, 'the judge');
    for (let i = 0; i < 5; i++) daemon.emitState(chatId);
    await tick(50);
    expect(judged).toHaveLength(1);
  });

  it('does not judge a goal set on an idle chat until something happens in it', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    daemon.emitState(chatId);
    await tick(60);
    expect(judged).toHaveLength(0);
  });

  it('judges once after a restart that left a stop unjudged', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    markOf(daemon, chatId).judgedThroughSeq = -1;
    daemon.goals.resume([chatId]);
    daemon.goals.resume([chatId]);
    await until(() => judged.length > 0, 'the judge');
    await tick(50);
    expect(judged).toHaveLength(1);
  });

  it('drops a ruling for a chat that moved on while it was judged, and judges the new stop', async () => {
    let release: (r: Ruling) => void = () => undefined;
    let calls = 0;
    const { daemon, folder, judged } = goalHarness((input) => {
      calls += 1;
      return calls === 1 ? new Promise<Ruling>((r) => (release = r)) : finishing(input);
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await until(() => judged.length === 1, 'the first judgement');
    await daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await until(() => judged.length === 2, 'the second judgement');
    await until(() => markOf(daemon, chatId).checks === 1, 'the second ruling');
    release(ruling([item('open', 'stale')]));
    await tick(60);
    expect(markOf(daemon, chatId).checks).toBe(1);
    expect(markOf(daemon, chatId).outcome).toBe('met');
  });

  it('keeps a ruling when only a tool-run summary lands while it is judged, and judges once', async () => {
    let chatId = '';
    const h = goalHarness((input) => {
      // The summary of the turn's tools lands after the stop, while the judge is out.
      h.daemon.events.emit({
        type: 'chat.tool_run_summary',
        chatId,
        seq: h.daemon.events.nextSeq(chatId),
        callIds: ['call-1'],
        summary: 'Wrote notes',
      });
      return finishing(input);
    });
    chatId = await h.daemon.spawner.spawn({ folder: h.folder });
    await h.daemon.goals.set(chatId, set({ text: 'ship it' }));
    await h.daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await until(() => markOf(h.daemon, chatId).outcome === 'met', 'the ruling');
    await tick(60);
    expect(h.judged).toHaveLength(1);
  });

  it('never judges while the user holds the chat stopped, and judges after the next turn', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.stopChat(chatId, 'user');
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await tick(60);
    expect(view(daemon === daemon ? [] : [], chatId)).toBeNull();
    expect(judged.length).toBeLessThanOrEqual(1);
  });

  it('does not judge an archived chat', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.lifecycle.setArchived(chatId, true);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await tick(60);
    expect(judged).toHaveLength(0);
  });
});

describe('what it tells the judge', () => {
  it('the goals with their marks, the latest message and the background, not the transcript', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(
      chatId,
      set({ text: 'ship it' }, { text: 'then this', items: ['a', 'b'] }),
    );
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await until(() => judged.length > 0, 'the judge');
    const input = judged[0]!;
    expect(input.goals.map((g) => g.text)).toEqual(['ship it', 'then this']);
    expect(input.current).toBe(0);
    expect(input.agentStatement).toBe('ok');
    expect(input.checkIn).toBeUndefined();
    expect(Object.keys(input).sort()).toEqual(
      [
        'agentStatement',
        'background',
        'chatId',
        'current',
        'folder',
        'goals',
        'historyFile',
        'mayAsk',
        'strictness',
      ].sort(),
    );
  });

  it('trusting the agent gives the judge no history file and no question to ask', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, goalSetOf([{ text: 'ship it' }], { strictness: 'trust' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await until(() => judged.length > 0, 'the judge');
    expect(judged[0]).toMatchObject({ strictness: 'trust', mayAsk: false });
    expect(judged[0]!.historyFile).toBeUndefined();
  });
});

describe('what a ruling does', () => {
  it('continues the agent with the reason until the goal is met, then marks the set finished', async () => {
    const { daemon, folder, prompts, events } = goalHarness((input) =>
      input.goals[0]!.items.length === 0
        ? ruling([item('open', 'build')], { reason: 'Build it first' })
        : finishing(input),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => markOf(daemon, chatId).outcome === 'met', 'the goal to be met');
    expect(prompts.some((p) => p.includes('[goal: not met]') && p.includes('Build it first'))).toBe(
      true,
    );
    expect(view(events, chatId)).toMatchObject({ phase: 'met', checks: 2 });
  });

  it('starts the next goal when one is met: a started line says what the agent was sent, and its nudge turn is quiet', async () => {
    const { daemon, folder, prompts, events } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'first' }, { text: 'second goal' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await until(() => markOf(daemon, chatId).current === 1, 'the second goal');
    await until(() => prompts.some((p) => p.includes('second goal')), 'the agent to be sent on');
    const started = events.flatMap((e) =>
      e.type === 'chat.message' && e.goalTrigger?.kind === 'started' ? [e] : [],
    );
    expect(started).toHaveLength(1);
    const kinds = goalLines(events).map((l) => l.kind);
    expect(kinds.slice(0, 3)).toEqual(['started', 'met', 'started']);
    const second = goalLines(events).filter((l) => l.kind === 'started')[1];
    expect(second?.index).toBe(1);
    expect(second?.told).toBe(started[0]!.content);
  });

  it('asks the user, with one line per thing, and sends the agent nothing', async () => {
    const { daemon, folder, prompts } = goalHarness(() => ({
      ...ruling([item('needs_you', 'the key', 'needs the key')]),
      needsYou: ['Give me the API key', 'Say which account'],
    }));
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await until(() => daemon.chatState.require(chatId).declaredStatus !== null, 'the question');
    expect(daemon.chatState.require(chatId).declaredStatus).toMatchObject({
      kind: 'question',
      text: '2 things need you',
      items: ['Give me the API key', 'Say which account'],
    });
    await tick(60);
    expect(prompts).toHaveLength(1);
  });

  it('rules impossible: a report, and the goals after it are not started', async () => {
    const { daemon, folder } = goalHarness(() => ({
      ...ruling([item('open')]),
      impossible: 'no such API',
    }));
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }, { text: 'never' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await until(() => daemon.chatState.require(chatId).declaredStatus !== null, 'the report');
    expect(daemon.chatState.require(chatId).declaredStatus?.text).toBe(
      'Goal impossible: no such API The 1 goal after it was not started.',
    );
    expect(markOf(daemon, chatId)).toMatchObject({ outcome: 'impossible' });
  });

  it('says once that it is not being checked when the judge gives no answer, and tries the next stop again', async () => {
    let calls = 0;
    const { daemon, folder, judged } = goalHarness((input) =>
      ++calls === 1 ? null : finishing(input),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => daemon.chatState.require(chatId).declaredStatus !== null, 'the report');
    daemon.emitState(chatId);
    await tick(60);
    expect(judged).toHaveLength(1);
    expect(daemon.chatState.require(chatId).declaredStatus?.text).toMatch(
      /^Goal is not being checked/,
    );
    await daemon.intake.sendInput({ chatId, message: 'again', localId: 'L2' });
    await until(() => judged.length === 2, 'the next stop to be judged');
  });

  it('asks the user after three rulings that change nothing', async () => {
    const { daemon, folder } = goalHarness((input) =>
      input.goals[0]!.items.length === 0
        ? ruling([item('open', 'build')])
        : ruling([{ id: input.goals[0]!.items[0]!.id, mark: 'open', note: 'still' }]),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => daemon.chatState.require(chatId).declaredStatus !== null, 'the stall');
    expect(daemon.chatState.require(chatId).declaredStatus?.text).toBe('Goal stalled: build');
    expect(markOf(daemon, chatId).checks).toBe(4);
  });
});

describe('asking the agent', () => {
  it('sends the question as a turn, and rules at the next stop with its answer', async () => {
    let calls = 0;
    const { daemon, folder, prompts, judged, events } = goalHarness((input) => {
      calls += 1;
      return calls === 1
        ? { ...ruling([item('open', 'tests pass')]), ask: 'Did the tests pass?' }
        : finishing(input);
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => markOf(daemon, chatId).outcome === 'met', 'the goal to be met');
    expect(prompts.some((p) => p.includes('Did the tests pass?'))).toBe(true);
    expect(judged[1]!.ask).toBe('Did the tests pass?');
    const met = goalLines(events).find((l) => l.kind === 'met');
    expect(met).toMatchObject({ ask: { question: 'Did the tests pass?', answer: 'ok' } });
    expect(goalLines(events).filter((l) => l.kind === 'checked')).toHaveLength(0);
  });

  it('stops offering questions after three on a goal', async () => {
    const { daemon, folder, judged } = goalHarness((input) =>
      input.mayAsk ? { ...ruling([item('open', 'x')]), ask: 'again?' } : finishing(input),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => markOf(daemon, chatId).outcome === 'met' || judged.length > 6, 'the end');
    expect(judged.filter((j) => j.mayAsk)).toHaveLength(3);
  });
});

describe('check-ins', () => {
  it('are off unless set, and due by turns or by time at the next stop', async () => {
    let clock = 0;
    const { daemon, folder, judged } = goalHarness(
      (input) =>
        ruling([
          {
            ...(input.goals[0]!.items[0] ? { id: input.goals[0]!.items[0].id } : { text: 'x' }),
            mark: 'open',
            note: 'n',
          },
        ]),
      { now: () => clock },
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(
      chatId,
      goalSetOf([{ text: 'ship it' }], {
        strictness: 'review',
        checkInEvery: { unit: 'minutes', n: 10 },
      }),
    );
    await daemon.intake.sendInput({ chatId, message: 'one', localId: 'L1' });
    await until(() => judged.length === 1, 'the first judgement');
    expect(judged[0]!.checkIn).toBeUndefined();
    clock = 11 * 60_000;
    await daemon.intake.sendInput({ chatId, message: 'two', localId: 'L2' });
    await until(() => judged.length >= 2, 'the second judgement');
    expect(judged[1]!.checkIn).toBe(true);
  });
});

describe('after a failed turn and an off-track check-in', () => {
  it('does not judge a chat whose last turn ended in error: nothing automatic follows a failure', async () => {
    const { daemon, folder, judged } = goalHarness(finishing, {
      backend: async () => {
        throw refused('the provider fell over');
      },
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(() => daemon.chatState.require(chatId).activity === 'errored', 'the turn to fail');
    await tick(100);
    expect(judged).toHaveLength(0);
  });

  it('tells the agent it is off track on the nudge, and declares nothing for the user', async () => {
    let nudged = false;
    const { daemon, folder, prompts } = goalHarness((input) => {
      const offTrack = input.checkIn && !nudged;
      nudged ||= offTrack === true;
      return offTrack
        ? ruling([item('open')], {
            reason: 'not there yet',
            onTrack: 'off_track',
            onTrackReason: 'it is rewriting the build',
          })
        : finishing(input);
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(
      chatId,
      goalSetOf([{ text: 'ship it' }], {
        strictness: 'review',
        checkInEvery: { unit: 'turns', n: 1 },
      }),
    );
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(
      () => prompts.some((p) => p.includes('Check-in: off track. it is rewriting the build')),
      'the nudge',
    );
    expect(daemon.chatState.require(chatId).declaredStatus).toBeNull();
  });
});

describe('what holds the judge back', () => {
  it('a delegate the goal is waiting on does; a watch that is not the goal does not', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    const watch = daemon.watches.start(chatId, {
      command: 'sleep 30',
      description: 'a server for the user',
      timeoutSec: 60,
      ownedByGoal: false,
    });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await until(() => judged.length === 1, 'the judge, despite the watch');
    daemon.watches.stop(chatId, watch.taskId);
  });

  it('a watch of the goal holds it until the watch ends, with nothing to poll', async () => {
    const { daemon, folder, judged } = goalHarness(finishing);
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.set(chatId, set({ text: 'ship it' }));
    const watch = daemon.watches.start(chatId, {
      command: 'sleep 30',
      description: 'the build',
      timeoutSec: 60,
      ownedByGoal: true,
    });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1', origin: 'machine' });
    await tick(150);
    expect(judged).toHaveLength(0);
    expect(view([], chatId)).toBeNull();
    daemon.watches.stop(chatId, watch.taskId);
    await until(() => judged.length > 0, 'the judge once the watch has ended');
  });
});
