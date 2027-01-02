// goalPrompt.ts: what a goal's judge chat is told, built from the goal as it stands.

import { describe, expect, it } from 'vitest';
import type { GoalView } from '@patch/wire';
import { judgeSystemPrompt } from '../src/goalPrompt.js';
import { PromptStore } from '../src/promptStore.js';
import { buildGoalNote } from '../src/reminders.js';

const goal = (over: Partial<GoalView> = {}): GoalView => ({
  id: 'g1',
  title: 'ship it',
  instructions: '',
  items: [{ id: 'i1', text: 'tests pass', mark: 'open', note: '' }],
  judgeChatId: null,
  complete: false,
  ...over,
});

describe('the judge prompt', () => {
  it('names the step and its lines with their ids', () => {
    const p = judgeSystemPrompt([goal()]);
    expect(p).toContain('ship it');
    expect(p).toContain('(id i1)');
    expect(p).not.toContain('(id g1)');
  });

  it('names each step by its id when it rules on several', () => {
    const p = judgeSystemPrompt([goal(), goal({ id: 'g2', title: 'tell people', items: [] })]);
    expect(p).toContain('ship it (id g1)');
    expect(p).toContain('tell people (id g2)');
  });

  it('adds the user’s guidance', () => {
    const store = new PromptStore({
      overrides: () => ({
        'goal.judge.guidance': { text: 'Global rule', baseHash: 'x', editedAt: 0 },
      }),
    });
    expect(judgeSystemPrompt([goal()], store)).toContain('Global rule');
  });

  it('speaks of no removed concept', () => {
    const p = judgeSystemPrompt([goal()]);
    for (const gone of ['not_met', 'appeal', 'HISTORY FILE', 'stringency']) {
      expect(p).not.toContain(gone);
    }
  });
});

describe('the goal note', () => {
  it('tells the agent the goal, and that it was cleared', () => {
    expect(buildGoalNote('ship it')).toContain('ship it');
    expect(buildGoalNote(null)).toMatch(/clear|no longer/i);
  });
});
