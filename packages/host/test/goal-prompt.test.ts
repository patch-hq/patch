// goalPrompt.ts, goalVerdictTool.ts and the goal notes: the prompt text states only what is true
// of the judge it is sent to.

import { describe, expect, it } from 'vitest';
import type { GoalEvalInput } from '../src/goalEvalTypes.js';
import { APPEAL_PROMPT, buildPrompt } from '../src/goalPrompt.js';
import { VERDICT_DEFINITIONS } from '../src/goalVerdictTool.js';
import { buildGoalNote } from '../src/todos.js';

const TOOLS = 'You have read-only';
const HISTORY_IN_CORE = "read the chat's history file";

function input(strictness: GoalEvalInput['strictness'], historyFile?: string): GoalEvalInput {
  return {
    chatId: 'c1',
    folder: '/tmp/f',
    strictness,
    goals: [{ id: 'g1', kind: 'prose', text: 'ship it', title: null, items: [], outcome: null }],
    current: 0,
    background: 'No background tasks or monitors are running or have run.',
    agentStatement: 'done',
    mayAsk: false,
    ...(historyFile ? { historyFile } : {}),
  };
}

describe('the judge prompt says only what the judge has', () => {
  it('at trust: no tools sentence and no history file', () => {
    const p = buildPrompt(input('trust'), '');
    expect(p).not.toContain(TOOLS);
    expect(p).not.toContain(HISTORY_IN_CORE);
    expect(p).not.toContain('HISTORY FILE');
    expect(p).toContain("Do not rule from the agent's own words alone.");
  });

  it.each(['review', 'full'] as const)('at %s: the tools and history sentence, verbatim', (s) => {
    const p = buildPrompt(input(s, '/tmp/h.txt'), '');
    expect(p).toContain(
      "You have read-only\ntools (Read, Grep, Glob): read the chat's history file (it holds every message, tool call and tool\nresult, including any skill that was loaded) and the files in the working folder whenever what you\nare about to rule depends on them. Do not rule from the agent's own words alone.",
    );
    expect(p).toContain('HISTORY FILE: /tmp/h.txt');
  });

  it('speaks of item marks, not the removed verdicts', () => {
    const p = buildPrompt(input('full', '/tmp/h.txt'), '');
    for (const gone of [
      'not_met',
      'judge blocked',
      'judge waiting',
      'scope above',
      'tool activity',
    ]) {
      expect(p).not.toContain(gone);
    }
    expect(p).toContain('needs_you, not open');
    expect(APPEAL_PROMPT).toContain('the right mark');
    expect(APPEAL_PROMPT).not.toContain('verdict');
  });
});

describe('verdict definitions', () => {
  it('has no refused or waiting verdict', () => {
    expect(Object.keys(VERDICT_DEFINITIONS).sort()).toEqual([
      'blocked',
      'impossible',
      'met',
      'not_met',
    ]);
  });
});

describe('the goal notes to the agent', () => {
  it('say the goal is checked when the chat stops', () => {
    const set = buildGoalNote('Ship it');
    expect(set).toContain('When this chat stops, the host checks it');
    expect(set).not.toContain('After each turn');
    expect(buildGoalNote(null)).toContain('nothing is evaluating your work against one');
  });
});
