import { describe, expect, it, vi } from 'vitest';
import { EnvelopeHandler, type EnvelopeHost } from '../src/chat/envelopes.js';
import { MAIN_TRACK_POLICY, type TurnRun } from '../src/chat/turnRun.js';

function setup() {
  const calls: string[] = [];
  const mark = (name: string) => vi.fn(() => void calls.push(name));
  const modes: string[] = [];
  const host = {
    chatState: { get: () => ({ sessionId: 's' }) },
    branches: { sessionOf: () => 's' },
    now: () => 1,
    parks: { admit: mark('admit') },
    goalJudge: { noteToolCall: mark('goalCall'), noteToolResult: mark('goalResult') },
    repeatFailures: { onToolUse: mark('repeatUse'), onToolResult: () => undefined },
    hostFacts: { emit: mark('facts') },
    todos: { mirrorWrite: mark('todos') },
    files: { noteEditToolUse: mark('editUse'), noteEditToolResult: mark('editResult') },
    permissionMode: { of: () => 'default', automatic: (_c: string, m: string) => modes.push(m) },
    harnessOf: () => 'claude',
    stopRepeatingChat: vi.fn(),
  } as unknown as EnvelopeHost;
  const run = {
    chatId: 'c1',
    policy: MAIN_TRACK_POLICY,
    toolsInFlight: new Map(),
    events: { nextSeq: () => 1, emit: (e: { type: string }) => calls.push(e.type) },
  } as unknown as TurnRun;
  return { handler: new EnvelopeHandler(host), run, calls, modes };
}

describe('tool envelopes', () => {
  it('a tool call is emitted, then its side jobs run in order', () => {
    const { handler, run, calls } = setup();
    handler.handle(run, { type: 'tool_use', tool: { name: 'Bash', callId: 'a', args: {} } });
    expect(calls).toEqual([
      'admit',
      'chat.tool_call',
      'goalCall',
      'repeatUse',
      'facts',
      'todos',
      'editUse',
    ]);
    expect(run.toolsInFlight.has('a')).toBe(true);
  });

  it('plan mode entered by the agent is restored only when ExitPlanMode succeeds', () => {
    const { handler, run, modes } = setup();
    const use = (name: string) =>
      handler.handle(run, { type: 'tool_use', tool: { name, callId: name, args: {} } });
    const result = (isError: boolean) =>
      handler.handle(run, {
        type: 'tool_result',
        toolResult: { name: 'ExitPlanMode', callId: 'x', result: '', isError },
      });
    use('EnterPlanMode');
    result(true);
    expect(modes).toEqual(['plan']);
    result(false);
    expect(modes).toEqual(['plan', 'default']);
  });
});
