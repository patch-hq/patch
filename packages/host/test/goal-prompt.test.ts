// goalPrompt.ts: what a goal's judge chat is told, built from the goal as it stands.

import { describe, expect, it } from 'vitest';
import type { GoalView } from '@patch/wire';
import { judgeSystemPrompt } from '../src/goalPrompt.js';
import { PromptStore } from '../src/promptStore.js';
import { buildGoalNote } from '../src/todos.js';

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
  it('names the goal and its items with their ids, and only that goal', () => {
    const p = judgeSystemPrompt(goal(), 'chat_1');
    expect(p).toContain('ship it');
    expect(p).toContain('(id i1)');
  });

  it('names the working chat, for the tools that read it', () => {
    expect(judgeSystemPrompt(goal(), 'chat_42')).toContain('THE WORKING CHAT: chat_42');
  });

  it('adds the goal’s own instructions after the guidance header', () => {
    expect(judgeSystemPrompt(goal(), 'chat_1')).not.toContain('Be strict');
    expect(judgeSystemPrompt(goal({ instructions: 'Be strict' }), 'chat_1')).toContain('Be strict');
  });

  it('puts the user’s global guidance before the goal’s', () => {
    const store = new PromptStore({
      overrides: () => ({
        'goal.judge.guidance': { text: 'Global rule', baseHash: 'x', editedAt: 0 },
      }),
    });
    const p = judgeSystemPrompt(goal({ instructions: 'Goal rule' }), 'chat_1', store);
    expect(p.indexOf('Global rule')).toBeLessThan(p.indexOf('Goal rule'));
  });

  it('speaks of no removed concept', () => {
    const p = judgeSystemPrompt(goal(), 'chat_1');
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
