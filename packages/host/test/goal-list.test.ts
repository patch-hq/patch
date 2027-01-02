// spec/04 § Goals: the list the agent keeps is part of the chat's goal.

import { describe, expect, it } from 'vitest';
import { listOf, withList, type ListEntry } from '../src/chat/goalList.js';
import { applyGoalInput, goalSetOf, type StoredGoalSet } from '../src/chat/goalSet.js';
import { goalHarness, tick, until, verdict } from './support/goalHarness.js';

const list = (...entries: string[]): ListEntry[] =>
  entries.map((e) => ({
    text: e.replace(/^[-x>] /, ''),
    status: e.startsWith('x') ? 'completed' : e.startsWith('>') ? 'in_progress' : 'pending',
  }));
/** "x step" done, "~ step" said done, "- step" open; lines under a step are indented. */
const shown = (set: StoredGoalSet | null): string[] =>
  (set?.goals ?? []).flatMap((g) => [
    `${g.complete ? 'x' : g.said ? '~' : '-'} ${g.title}`,
    ...g.items.map((i) => `  ${i.mark === 'done' ? 'x' : i.doing ? '>' : '-'} ${i.text}`),
  ]);
const byPerson = (...steps: string[]) =>
  applyGoalInput(null, goalSetOf(steps.map((text) => ({ text }))), 1);

describe('the list joins the goal', () => {
  it('is the goal’s steps when the chat has none, and a finished one is what the agent says', () => {
    const first = withList(null, list('> read', '- write', '- ship'), 1);
    expect(shown(first)).toEqual(['- read', '- write', '- ship']);
    const next = withList(first, list('x read', '> write', '- ship'), 2)!;
    expect(shown(next)).toEqual(['~ read', '- write', '- ship']);
    expect(next.current).toBe(1);
    expect(next.goals.map((g) => g.id)).toEqual(first!.goals.map((g) => g.id));
  });

  it('goes under the step being worked on when a person set the steps', () => {
    const set = withList(byPerson('A', 'B'), list('x read', '> write'), 2);
    expect(shown(set)).toEqual(['- A', '  x read', '  > write', '- B']);
  });

  it('marks a step it names rather than adding it again', () => {
    const set = withList(byPerson('A', 'B'), list('x A', '> B', '- extra'), 2)!;
    expect(shown(set)).toEqual(['~ A', '  - extra', '- B']);
    expect(set.current).toBe(1);
  });

  it('takes out what the agent dropped unfinished, and never what a person wrote', () => {
    const before = withList(byPerson('A'), list('x read', '- write', '- ship'), 2)!;
    before.goals[0]!.items.push({ id: 'mine', text: 'mine', mark: 'open', note: '' });
    expect(shown(withList(before, list('- ship'), 3))).toEqual([
      '- A',
      '  x read',
      '  - ship',
      '  - mine',
    ]);
    expect(withList(withList(null, list('- a'), 1), [], 2)).toBeNull();
  });

  it('puts a new line where the agent put it', () => {
    const before = withList(null, list('- a', '- c'), 1);
    expect(shown(withList(before, list('- a', '- b', '- c'), 2))).toEqual(['- a', '- b', '- c']);
  });

  it('keeps lines with the same words apart', () => {
    const before = withList(null, list('- test', '- test'), 1);
    expect(shown(withList(before, list('x test', '- test'), 2))).toEqual(['~ test', '- test']);
  });

  it('starts a new goal once the last is finished', () => {
    const done = { ...byPerson('A'), endedAt: 5, current: 1 };
    done.goals[0]!.complete = true;
    expect(shown(withList(done, list('- next'), 6))).toEqual(['- next']);
  });

  it('reads only a list', () => {
    expect(listOf({ todos: [{ content: 'a', status: 'pending' }] })).toEqual(list('- a'));
    for (const bad of [
      null,
      {},
      { todos: 'x' },
      { todos: [{ content: '', status: 'pending' }] },
      { todos: [{ content: 'a', status: 'later' }] },
    ]) {
      expect(listOf(bad)).toBeNull();
    }
  });

  it('takes a long list without slowing', () => {
    const long = list(...Array.from({ length: 5000 }, (_, i) => `- step ${i}`));
    const start = performance.now();
    withList(withList(null, long, 1), long, 2);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('in a chat', () => {
  const todos = (...entries: string[]) => ({
    todos: list(...entries).map(({ text, status }) => ({ content: text, status })),
  });

  it('reviews everything the agent says is done in one go, and says the goal is set once', async () => {
    let chatId = '';
    const h = goalHarness(() => verdict('complete'), {
      backend: async () => {
        h.daemon.goals.listWritten(chatId, todos('> read', '- write'));
        h.daemon.goals.listWritten(chatId, todos('x read', 'x write'));
      },
    });
    chatId = await h.daemon.spawner.spawn({ folder: h.folder });
    await h.daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(
      () => h.daemon.chatState.require(chatId).goalSet?.endedAt !== undefined,
      'the goal to end',
    );
    await tick();
    expect(h.judged).toHaveLength(1);
    expect(h.prompts).toHaveLength(1);
    const said = h.events.flatMap((e) =>
      e.type === 'chat.message' && e.chatId === chatId && e.role === 'system' ? [e.content] : [],
    );
    expect(said.filter((t) => t.startsWith('Goal set'))).toEqual(['Goal set: 2 steps']);
  });

  it('leaves a subagent’s list out of its goal', async () => {
    const h = goalHarness(() => verdict('complete'));
    const parent = await h.daemon.spawner.spawn({ folder: h.folder });
    const child = await h.daemon.spawner.spawn({
      folder: h.folder,
      subagent: { parentChatId: parent, label: 'part' },
    });
    h.daemon.goals.listWritten(child, todos('- a'));
    expect(h.daemon.chatState.require(child).goalSet).toBeNull();
  });

  it('starts a chat at rest on the step a person gives it, and not on one further down', async () => {
    const h = goalHarness(() => verdict('waiting', 'the build'));
    const chatId = await h.daemon.spawner.spawn({ folder: h.folder });
    const by = { person: true, start: true };
    const steps = goalSetOf([{ text: 'first' }]);
    await h.daemon.goals.set(chatId, steps, by);
    await until(() => h.judged.length === 1, 'the first stop');
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain('first');
    await tick();
    await h.daemon.goals.set(
      chatId,
      { goals: [...steps.goals, ...goalSetOf([{ text: 'later' }]).goals] },
      by,
    );
    await tick(80);
    expect(h.prompts).toHaveLength(1);
  });
});
