// The goal judge reports what it asked (BUILD-PLAN § 2, capture point 9): the exact prompt it sent and
// the tools it had at that strictness, before it asks.

import { describe, expect, it } from 'vitest';
import type { JudgeAsked } from '../../src/context/capture.js';
import { makeGoalEvaluator } from '../../src/goalEvaluator.js';
import type { GoalEvalInput } from '../../src/goalEvalTypes.js';
import type { SdkBackend, SdkRunOptions } from '../../src/sdkBackend.js';
import { withSessions } from '../support/sessions.js';

const input = (strictness: GoalEvalInput['strictness']): GoalEvalInput => ({
  chatId: 'chat-1',
  folder: '/tmp',
  goals: [{ id: 'g1', kind: 'prose', text: 'Ship it', title: null, items: [], outcome: null }],
  current: 0,
  background: 'No background tasks or monitors are running or have run.',
  agentStatement: 'Done.',
  mayAsk: false,
  strictness,
});

function judge(seen: SdkRunOptions[]) {
  const sdkBackend: SdkBackend = withSessions({
    run: async function* (o) {
      seen.push(o);
      yield { type: 'result', sessionId: 's' };
    },
  });
  return makeGoalEvaluator({
    sdkBackend,
    resolveOAuth: () => ({ ok: true, accessToken: 'token' }),
  });
}

describe('the judge’s report of what it asked', () => {
  it('is the prompt it sent, with the read tools it has at review', async () => {
    const seen: SdkRunOptions[] = [];
    const asked: JudgeAsked[] = [];
    await judge(seen)(input('review'), (a) => asked.push(a));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toBe(seen[0]!.prompt);
    expect(asked[0]!.tools).toEqual(['Read', 'Grep', 'Glob', 'give_verdict']);
    expect(asked[0]!.strictness).toBe('review');
    expect(asked[0]!.model).toBe(seen[0]!.model);
  });

  it('at trust the judge has no read tools', async () => {
    const asked: JudgeAsked[] = [];
    await judge([])(input('trust'), (a) => asked.push(a));
    expect(asked[0]!.tools).toEqual(['give_verdict']);
  });

  it('asks as before when nobody is listening', async () => {
    const seen: SdkRunOptions[] = [];
    await judge(seen)(input('trust'));
    expect(seen).toHaveLength(1);
  });
});
