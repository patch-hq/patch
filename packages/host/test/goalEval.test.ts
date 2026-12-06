// spec/04 § Goals — the evaluator judges a chat's goal condition against the
// conversation after each turn settles. This guards the pure parser (raw
// model reply → {verdict, reason} | null) and the SDK-backed generator
// wrapper, including the Claude-vs-Codex model choice ("any provider").

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import {
  parseGoalVerdict,
  verdictTool,
  makeGoalEvaluator,
  renderGoalTranscript,
  renderAgentStatement,
  renderUserScope,
  GOAL_EVAL_MODEL,
} from '../src/goalEval.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import type { OAuthCheckResult } from '../src/hostOptions.js';

const silent = pino({ level: 'silent' });

const baseInput = {
  chatId: 'chat-1',
  condition: 'Ship the release by Friday',
  transcript: 'user: ship it\n\nassistant: working on it',
  turnsEvaluated: 1,
  folder: '/work/x',
  background: 'No background task is running now. Most recent:\n- tail logs: exited (exit 0)',
  userScope: 'ship the release; do not redesign the page',
  agentStatement: 'Release shipped. The test found a layout bug in the header; leaving it.',
};

describe('parseGoalVerdict', () => {
  it.each(['met', 'not_met', 'refused', 'blocked', 'waiting', 'impossible'])(
    'parses a %s verdict',
    (verdict) => {
      expect(parseGoalVerdict({ verdict, reason: 'Because.' })).toEqual({
        verdict,
        reason: 'Because.',
      });
    },
  );

  it('caps an over-long reason with an ellipsis', () => {
    const out = parseGoalVerdict({ verdict: 'not_met', reason: 'a'.repeat(2500) });
    expect(out).not.toBeNull();
    expect((out as { reason: string }).reason.length).toBeLessThanOrEqual(2000);
    expect((out as { reason: string }).reason.endsWith('…')).toBe(true);
  });

  it('keeps a multi-sentence reason whole', () => {
    const reason = 'The work was built and checked. '.repeat(15).trim();
    expect(parseGoalVerdict({ verdict: 'met', reason })?.reason).toBe(reason);
  });

  it('carries a check-in on-track answer', () => {
    expect(
      parseGoalVerdict({
        verdict: 'not_met',
        reason: 'r',
        onTrack: 'off_track',
        onTrackReason: 'going in circles',
      }),
    ).toEqual({
      verdict: 'not_met',
      reason: 'r',
      onTrack: 'off_track',
      onTrackReason: 'going in circles',
    });
    expect(parseGoalVerdict({ verdict: 'met', reason: 'r', onTrack: 'maybe' })).toBeNull();
  });

  it('returns null for anything that is not a usable call', () => {
    expect(parseGoalVerdict(undefined)).toBeNull();
    expect(parseGoalVerdict('met')).toBeNull();
    expect(parseGoalVerdict({ verdict: 'maybe', reason: 'x' })).toBeNull();
    expect(parseGoalVerdict({ verdict: 'met' })).toBeNull();
    expect(parseGoalVerdict({ verdict: 'met', reason: '  ' })).toBeNull();
  });
});

describe('verdictTool', () => {
  it('holds every verdict with its meaning, so no prompt edit can remove them', () => {
    const tool = verdictTool();
    const verdict = (
      tool.inputSchema['properties'] as Record<string, { enum: string[]; description: string }>
    )['verdict']!;
    expect(verdict.enum).toEqual(['met', 'not_met', 'refused', 'blocked', 'waiting', 'impossible']);
    for (const v of verdict.enum) expect(verdict.description).toContain(`"${v}":`);
  });

  it('narrows the verdicts for a second opinion and adds on-track for a check-in', () => {
    const narrow = verdictTool({ verdicts: ['blocked', 'impossible'] });
    expect(
      (narrow.inputSchema['properties'] as Record<string, { enum: string[] }>)['verdict']!.enum,
    ).toEqual(['blocked', 'impossible']);
    expect(
      Object.keys(verdictTool({ checkIn: true }).inputSchema['properties'] as object),
    ).toContain('onTrack');
  });
});

describe('renderUserScope / renderAgentStatement', () => {
  const msgs = [
    { role: 'user' as const, content: 'first ask' },
    { role: 'assistant' as const, content: 'old reply' },
    { role: 'user' as const, content: 'second ask' },
    { role: 'assistant' as const, content: 'blocked on X' },
  ];
  it('keeps only the user messages, oldest first', () => {
    expect(renderUserScope(msgs)).toBe('first ask\n\nsecond ask');
  });
  it('says so when there are none', () => {
    expect(renderUserScope([])).toBe('(no user messages)');
  });
  it('takes the latest assistant message', () => {
    expect(renderAgentStatement(msgs)).toBe('blocked on X');
    expect(renderAgentStatement([])).toBe('(the agent has not replied yet)');
  });
});

describe('renderGoalTranscript', () => {
  it('keeps the tail without starting on half of an emoji', () => {
    const out = renderGoalTranscript([{ role: 'user', content: '😀'.repeat(4000) }], 6001);
    expect(out).not.toMatch(/(^|[^\ud800-\udbff])[\udc00-\udfff]/);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('renders role: content pairs oldest first', () => {
    const out = renderGoalTranscript([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ]);
    expect(out).toBe('user: hello\n\nassistant: hi there');
  });

  it('truncates from the front when over the character cap, keeping the tail', () => {
    const long = 'x'.repeat(100);
    const out = renderGoalTranscript([{ role: 'user', content: long }], 20);
    expect(out.length).toBeLessThanOrEqual(22);
    expect(out.endsWith(long.slice(-20))).toBe(true);
  });
});

const TOOL = 'mcp__goaljudge__give_verdict';
const verdictCall = (args: Record<string, unknown>) => [
  { type: 'tool_use' as const, tool: { name: TOOL, args, callId: 'v1' } },
  { type: 'result' as const, sessionId: 's' },
];

describe('makeGoalEvaluator', () => {
  const okOAuth = (): OAuthCheckResult => ({ ok: true, accessToken: 'tok-123' });

  it('judges on the default model, answers through the verdict tool and may read files', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'All good' }));
    const resolveOAuth = vi.fn(okOAuth);
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth, logger: silent });
    const out = await evaluate({ ...baseInput, historyFile: '/tmp/h.txt' });
    expect(out).toEqual({ verdict: 'met', reason: 'All good' });
    expect(resolveOAuth).toHaveBeenCalledWith(GOAL_EVAL_MODEL);
    const opts = sdk.lastOptions();
    expect(opts?.model).toBe(GOAL_EVAL_MODEL);
    expect(opts?.inferenceProfile).toBe('investigator');
    expect(opts?.answerTool?.name).toBe('give_verdict');
    expect(opts?.permissionMode).toBe('bypassPermissions');
    expect(opts?.oauthAccessToken).toBe('tok-123');
    expect(opts?.cwd).toBe(baseInput.folder);
    expect(opts?.prompt).toContain(baseInput.condition);
    expect(opts?.prompt).toContain(baseInput.transcript);
    expect(opts?.prompt).toContain('/tmp/h.txt');
    expect(opts?.prompt).toContain('CHECK BEFORE YOU RULE');
    expect(opts?.prompt).not.toContain('JSON');
  });

  it('checks before ruling at every stringency level; the level only changes what it is handed', async () => {
    const run = async (stringency?: 1 | 2 | 3) => {
      const sdk = createMockSdkBackend();
      sdk.enqueue(verdictCall({ verdict: 'met', reason: 'ok' }));
      const evaluate = makeGoalEvaluator({
        sdkBackend: sdk,
        resolveOAuth: okOAuth,
        logger: silent,
        settings: () => ({
          guidance: '',
          model: GOAL_EVAL_MODEL,
          ...(stringency !== undefined ? { stringency } : {}),
        }),
      });
      await evaluate(baseInput);
      return sdk.lastOptions();
    };
    const one = await run(1);
    expect(one?.inferenceProfile).toBe('investigator');
    expect(one?.prompt).toContain('CHECK BEFORE YOU RULE');
    expect(one?.prompt).not.toContain(baseInput.transcript);
    expect(one?.prompt).toContain(baseInput.agentStatement);
    const two = await run(2);
    expect(two?.inferenceProfile).toBe('investigator');
    expect(two?.prompt).toContain(baseInput.transcript);
    expect(two?.prompt).not.toContain('DEPTH: maximum');
    expect((await run())?.prompt).toBe(two?.prompt);
    expect((await run(3))?.prompt).toContain('DEPTH: maximum');
  });

  it('judges a chat on a model endpoint on that model, and any other chat on the judge model', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'ok' }));
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'ok' }));
    const resolveOAuth = vi.fn(okOAuth);
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth, logger: silent });
    await evaluate({ ...baseInput, chatModel: 'openai/endpoint/ollama/qwen3:8b' });
    expect(sdk.lastOptions()?.model).toBe('openai/endpoint/ollama/qwen3:8b');
    expect(resolveOAuth).toHaveBeenLastCalledWith('openai/endpoint/ollama/qwen3:8b');
    await evaluate({ ...baseInput, chatModel: 'openai/gpt-5' });
    expect(sdk.lastOptions()?.model).toBe(GOAL_EVAL_MODEL);
  });

  it('gives the judge the host-verified background state so a "waiting" claim can be tested', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'not_met', reason: 'monitor already exited' }));
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    await evaluate(baseInput);
    const prompt = sdk.lastOptions()?.prompt ?? '';
    expect(prompt).toContain('verified by the host');
    expect(prompt).toContain('tail logs: exited (exit 0)');
    expect(prompt).toContain('that wait is only valid');
  });

  it('gives the judge the user scope and the agent blockers, and says out-of-scope work is not unmet', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'in scope done' }));
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    await evaluate(baseInput);
    const prompt = sdk.lastOptions()?.prompt ?? '';
    expect(prompt).toContain('do not redesign the page');
    expect(prompt).toContain('layout bug in the header');
    expect(prompt).toContain('outside that scope');
    expect(prompt).toContain('only the user can clear it');
  });

  it('puts the precedence rules in the fixed core: goal text, then a skill checkpoint, then the push to continue', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'blocked', reason: 'step 3' }));
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    await evaluate(baseInput);
    const prompt = sdk.lastOptions()?.prompt ?? '';
    expect(prompt).toContain('asking whether to go ahead');
    expect(prompt).toContain('PRECEDENCE');
    expect(prompt).toContain("don't stop for confirmations");
    expect(prompt).toContain('checkpoint in a skill');
    expect(prompt).toContain('blocked, not not_met');
  });

  it('adds the guidance Settings gives after the fixed core, never in place of it', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'ok' }));
    const resolveOAuth = vi.fn(okOAuth);
    const evaluate = makeGoalEvaluator({
      sdkBackend: sdk,
      resolveOAuth,
      logger: silent,
      settings: () => ({ guidance: 'Be very strict about what counts.', model: 'claude-sonnet-5' }),
    });
    await evaluate(baseInput);
    expect(resolveOAuth).toHaveBeenCalledWith('claude-sonnet-5');
    const opts = sdk.lastOptions();
    expect(opts?.model).toBe('claude-sonnet-5');
    expect(opts?.prompt).toContain('Be very strict about what counts.');
    expect(opts?.prompt).toContain('standing instruction');
    expect(opts?.prompt?.indexOf('standing instruction')).toBeLessThan(
      opts?.prompt?.indexOf('Be very strict') ?? 0,
    );
  });

  it('adds nothing when the guidance is empty', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'ok' }));
    const evaluate = makeGoalEvaluator({
      sdkBackend: sdk,
      resolveOAuth: okOAuth,
      logger: silent,
      settings: () => ({ guidance: '  ', model: GOAL_EVAL_MODEL }),
    });
    await evaluate(baseInput);
    expect(sdk.lastOptions()?.prompt).not.toContain('EXTRA GUIDANCE');
  });

  it('judges a chat on the model Settings names, whichever provider the chat runs on', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'met', reason: 'ok' }));
    const resolveOAuth = vi.fn(okOAuth);
    const evaluate = makeGoalEvaluator({
      sdkBackend: sdk,
      resolveOAuth,
      logger: silent,
      settings: () => ({ guidance: '', model: 'openai/gpt-5-codex' }),
    });
    await evaluate(baseInput);
    expect(resolveOAuth).toHaveBeenCalledWith('openai/gpt-5-codex');
    expect(sdk.lastOptions()?.model).toBe('openai/gpt-5-codex');
  });

  it('puts the appeal, its evidence and the ruling it disputes in front of the judge', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(
      verdictCall({ verdict: 'blocked', reason: 'Step 3 says to confirm; it is in the history' }),
    );
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    const out = await evaluate({
      ...baseInput,
      appeal: {
        verdict: 'blocked',
        argument: 'The skill says to stop and confirm',
        evidence: [
          { kind: 'skill_step', where: 'new-feature step 3', quote: 'confirm with the user' },
        ],
        previous: { verdict: 'not_met', reason: 'Go ahead' },
      },
    });
    expect(out?.verdict).toBe('blocked');
    const prompt = sdk.lastOptions()?.prompt ?? '';
    expect(prompt).toContain('disputes the latest ruling');
    expect(prompt).toContain('not_met — Go ahead');
    expect(prompt).toContain('new-feature step 3');
    expect(prompt).toContain('confirm with the user');
    expect(prompt).toContain('PRECEDENCE');
  });

  it('offers only blocked and impossible for the second opinion on an impossible ruling', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'blocked', reason: 'needs the password' }));
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    await evaluate({ ...baseInput, reviewImpossible: { reason: 'no access' } });
    const props = sdk.lastOptions()?.answerTool?.inputSchema['properties'] as {
      verdict: { enum: string[] };
    };
    expect(props.verdict.enum).toEqual(['blocked', 'impossible']);
  });

  it('returns null when no credential is available (no SDK call)', async () => {
    const sdk = createMockSdkBackend();
    const runSpy = vi.spyOn(sdk, 'run');
    const evaluate = makeGoalEvaluator({
      sdkBackend: sdk,
      resolveOAuth: () => ({ ok: false, reason: 'no-oauth' }),
      logger: silent,
    });
    expect(await evaluate(baseInput)).toBeNull();
    expect(runSpy).not.toHaveBeenCalled();
  });

  it('returns null when the judge ends without calling the verdict tool', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue([
      { type: 'assistant', content: 'I think it is probably done.' },
      { type: 'result', sessionId: 'sess-4' },
    ]);
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    expect(await evaluate(baseInput)).toBeNull();
  });

  it('returns null when the verdict call is not usable', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue(verdictCall({ verdict: 'maybe', reason: 'x' }));
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    expect(await evaluate(baseInput)).toBeNull();
  });

  it('returns null (never throws) when the SDK reports an error envelope', async () => {
    const sdk = createMockSdkBackend();
    sdk.enqueue([{ type: 'error', errorMessage: 'model overloaded' }]);
    const evaluate = makeGoalEvaluator({ sdkBackend: sdk, resolveOAuth: okOAuth, logger: silent });
    await expect(evaluate(baseInput)).resolves.toBeNull();
  });
});

describe('renderToolActivity', () => {
  it('renders calls with results and failures, bounded', async () => {
    const { renderToolActivity } = await import('../src/goalEval.js');
    const text = renderToolActivity([
      {
        name: 'Bash',
        args: 'curl patchhq.dev',
        result: '<footer>Acme Ltd</footer>',
        isError: false,
      },
      { name: 'Bash', args: 'gh pr view', result: 'not found', isError: true },
    ]);
    expect(text).toContain('Bash(curl patchhq.dev) -> <footer>Acme Ltd</footer>');
    expect(text).toContain('FAILED not found');
    expect(renderToolActivity([])).toBe('(no tool calls yet)');
  });
});
