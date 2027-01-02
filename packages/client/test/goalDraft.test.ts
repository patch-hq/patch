import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLineText, splitLine, type GoalSetInput, type GoalSetView } from '@patch/wire';
import {
  addToGoal,
  api,
  clearGoal,
  configureClient,
  newRow,
  outbox,
  sendGoalEdit,
  useChatStore,
  useGoalDraftStore,
  useGoalOutline,
  usePresenceStore,
} from '../src/index.js';
import { goalSetOf } from '../src/testing/goalFixtures.js';
import { memory, platformBase } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = 'patch.goalDraft:c1';
const setGoal = vi.spyOn(api, 'setGoal');
const sent = (): (GoalSetInput | null)[] => setGoal.mock.calls.map((c) => c[1]);
const titles = (goals: GoalSetInput | null): string[] => goals!.goals.map((g) => g.title);
const load = (goalSet: GoalSetView | null): void =>
  useChatStore.getState().adoptRow({ ...newRow('c1', 'h1', '/f'), goalSet });

/** The outline a surface has open on c1, as it reads now. */
function outline(set: GoalSetView | null): {
  now: () => ReturnType<typeof useGoalOutline>;
  show: (set: GoalSetView | null) => void;
} {
  let value!: ReturnType<typeof useGoalOutline>;
  const Probe = ({ goal }: { goal: GoalSetView | null }): null => {
    value = useGoalOutline('c1', goal);
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe, { goal: set }));
  });
  return {
    now: () => value,
    show: (goal) => act(() => root.update(createElement(Probe, { goal }))),
  };
}
const retitle = (o: ReturnType<typeof outline>, text: string): void => {
  const { lines, edit } = o.now();
  act(() => edit(setLineText(lines, lines[0]!.id, text)));
};

beforeEach(() => {
  configureClient(platformBase);
  useChatStore.getState()._reset();
  useGoalDraftStore.setState({ drafts: {} });
  usePresenceStore.setState({ connection: 'connected' });
  setGoal.mockReset().mockResolvedValue(undefined as never);
});
afterEach(() => {
  for (const e of outbox.list()) outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
  memory.clear();
});

describe('the goal as it is typed', () => {
  it('an empty goal is one blank line, the same one while nothing is typed', () => {
    const o = outline(null);
    const [line] = o.now().lines;
    expect(line).toMatchObject({ text: '', depth: 0 });
    o.show(null);
    expect(o.now().lines[0]!.id).toBe(line!.id);
  });

  it('is kept on the device and not sent until the goal is closed', async () => {
    load(goalSetOf('Ship'));
    const o = outline(goalSetOf('Ship'));
    retitle(o, 'Ship on Monday');
    expect(o.now().lines[0]!.text).toBe('Ship on Monday');
    expect(memory.get(KEY)).toContain('Ship on Monday');
    expect(setGoal).not.toHaveBeenCalled();

    sendGoalEdit('c1');
    sendGoalEdit('c1');
    await vi.waitFor(() => expect(sent().map(titles)).toEqual([['Ship on Monday']]));
    expect(useGoalDraftStore.getState().drafts).toEqual({});
    expect(memory.has(KEY)).toBe(false);
  });

  it('keeps what the agent did to the goal while it was being typed in', async () => {
    const before = goalSetOf('Ship', { items: [['Build', 'open']] });
    load(before);
    const o = outline(before);
    retitle(o, 'Ship it');
    const after = goalSetOf('Ship', {
      items: [
        ['Build', 'done'],
        ['Deploy', 'open'],
      ],
    });
    o.show(after);
    expect(o.now().lines.map((l) => l.text)).toEqual(['Ship it', 'Build', 'Deploy']);
    useChatStore.getState().patchRow('c1', { goalSet: after });
    sendGoalEdit('c1');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.goals[0]!.items!.map((i) => i.text)).toEqual(['Build', 'Deploy']);
  });

  it('blank lines are dropped, and an edit that changes nothing is not sent', async () => {
    load(goalSetOf('Ship'));
    const o = outline(goalSetOf('Ship'));
    const { lines, edit } = o.now();
    act(() => edit(splitLine(lines, 'g1', ['Ship', ''], () => 'blank').lines));
    sendGoalEdit('c1');
    await Promise.resolve();
    expect(setGoal).not.toHaveBeenCalled();
    expect(useGoalDraftStore.getState().drafts).toEqual({});
  });

  it('waits for the chat to load rather than replace a goal it cannot see', async () => {
    const o = outline(goalSetOf('Ship'));
    retitle(o, 'Ship on Monday');
    sendGoalEdit('c1');
    expect(useGoalDraftStore.getState().drafts['c1']).toBeDefined();
    load(goalSetOf('Ship'));
    sendGoalEdit('c1');
    await vi.waitFor(() => expect(sent().map(titles)).toEqual([['Ship on Monday']]));
  });

  it('goes with the goal when it is cleared', async () => {
    load(goalSetOf('Ship'));
    retitle(outline(goalSetOf('Ship')), 'Ship on Monday');
    clearGoal('c1');
    await vi.waitFor(() => expect(sent()).toEqual([null]));
    expect(memory.has(KEY)).toBe(false);
  });
});

describe('Add to goal', () => {
  it('puts a step at the end, one after another, before the server has answered', async () => {
    load(goalSetOf('Ship'));
    usePresenceStore.setState({ connection: 'reconnecting' });
    setGoal.mockReturnValue(new Promise(() => undefined) as never);
    addToGoal('c1', 'Write it up');
    await vi.waitFor(() => expect(outbox.list()).toHaveLength(1));
    addToGoal('c1', 'Tell people');
    await vi.waitFor(() => {
      const last = outbox.list().at(-1) as { body: { goals: GoalSetInput } };
      expect(titles(last.body.goals)).toEqual(['Ship', 'Write it up', 'Tell people']);
    });
  });
});
