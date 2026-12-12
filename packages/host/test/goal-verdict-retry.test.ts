// A give_verdict call the host cannot read is refused with what was wrong, so the judge can call
// again in the same run; the first usable call is the ruling, and an unusable one is logged with
// its problem instead of leaving the goal unchecked without a reason.

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { makeGoalEvaluator } from '../src/goalEvaluator.js';
import type { GoalEvalInput } from '../src/goalEvalTypes.js';
import { checkRuling, verdictTool } from '../src/goalVerdictTool.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { withSessions } from './support/sessions.js';

const input: GoalEvalInput = {
  chatId: 'chat-1',
  folder: '/tmp',
  goals: [{ id: 'g1', kind: 'prose', text: 'Ship it', title: null, items: [], outcome: null }],
  current: 0,
  background: 'No background tasks or monitors are running or have run.',
  agentStatement: 'Done.',
  mayAsk: false,
  strictness: 'trust',
};

const good = { reason: 'shipped', items: [{ mark: 'done', text: 'Ship it', note: 'it shipped' }] };
const bad = {
  reason: 'shipped',
  items: [{ mark: 'finished', text: 'Ship it', note: 'it shipped' }],
};

function judgeCalling(...calls: unknown[]) {
  const sdkBackend: SdkBackend = withSessions({
    run: async function* () {
      for (const args of calls) {
        yield {
          type: 'tool_use',
          sessionId: 's',
          tool: { id: 't', name: 'mcp__goaljudge__give_verdict', args },
        } as never;
      }
      yield { type: 'result', sessionId: 's' };
    },
  });
  const logged: Array<Record<string, unknown>> = [];
  const logger = pino(
    { level: 'warn' },
    { write: (line: string) => void logged.push(JSON.parse(line) as Record<string, unknown>) },
  );
  const evaluate = makeGoalEvaluator({
    sdkBackend,
    resolveOAuth: () => ({ ok: true, accessToken: 'token' }),
    logger,
  });
  return { evaluate, logged };
}

describe('checkRuling', () => {
  it('names what is wrong', () => {
    expect(checkRuling(bad)).toEqual({
      problem: 'items[0].mark must be one of open, done, needs_you',
    });
    expect(checkRuling({ items: good.items })).toEqual({ problem: 'reason is empty' });
    expect(checkRuling({ reason: 'x', items: '[]' })).toEqual({ problem: 'items is not an array' });
    expect(checkRuling({ ...good, needsYou: [''] })).toEqual({ problem: 'needsYou[0] is empty' });
  });

  it('reads a good call', () => {
    expect(checkRuling(good)).toMatchObject({ ok: { reason: 'shipped' } });
  });
});

describe('the verdict tool', () => {
  it('acknowledges a good call and refuses a bad one with its problem', () => {
    const tool = verdictTool();
    expect(tool.reply!(good)).toMatchObject({ isError: false });
    const refused = tool.reply!(bad);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('items[0].mark must be one of open, done, needs_you');
    expect(refused.text).toContain('give_verdict');
  });
});

describe('the evaluator', () => {
  it('takes the corrected call after a refused one', async () => {
    const { evaluate } = judgeCalling(bad, good);
    expect(await evaluate(input)).toMatchObject({ reason: 'shipped' });
  });

  it('keeps the first usable call', async () => {
    const { evaluate } = judgeCalling(good, { ...good, reason: 'later' });
    expect(await evaluate(input)).toMatchObject({ reason: 'shipped' });
  });

  it('logs what was wrong when no usable call came', async () => {
    const { evaluate, logged } = judgeCalling(bad);
    expect(await evaluate(input)).toBeNull();
    const line = logged.find((l) => l['msg'] === 'goal eval: the verdict call was not usable');
    expect(line?.['problem']).toBe('items[0].mark must be one of open, done, needs_you');
  });
});
