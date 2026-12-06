import { describe, expect, it } from 'vitest';
import { toolResultEffects, toolUseEffects } from '../src/chat/envelopes.js';

const kinds = (es: { k: string }[]) => es.map((e) => e.k);

describe('the side jobs an envelope sets off', () => {
  it('a tool call runs its jobs in order, and enters plan mode only for EnterPlanMode', () => {
    expect(kinds(toolUseEffects({ callId: 'c1', name: 'Bash', args: { command: 'ls' } }))).toEqual([
      'goalToolCall',
      'toolStarted',
      'repeatToolUse',
      'hostFacts',
      'mirrorTodos',
      'editToolUse',
    ]);
    expect(kinds(toolUseEffects({ callId: 'c2', name: 'EnterPlanMode', args: {} }))).toContain(
      'enterPlan',
    );
  });

  it('a tool result frees the call before its event and checks for a loop after it', () => {
    const { before, after } = toolResultEffects({ callId: 'c1', name: 'Bash', result: 'ok' });
    expect(kinds(before)).toEqual(['toolEnded', 'hostFacts', 'goalToolResult', 'editToolResult']);
    expect(kinds(after)).toEqual(['repeatToolResult']);
  });

  it('leaves plan mode only when ExitPlanMode succeeded', () => {
    const ok = toolResultEffects({ callId: 'c', name: 'ExitPlanMode', result: 'approved' });
    const denied = toolResultEffects({
      callId: 'c',
      name: 'ExitPlanMode',
      result: 'no',
      isError: true,
    });
    expect(kinds(ok.after)).toContain('exitPlan');
    expect(kinds(denied.after)).not.toContain('exitPlan');
  });
});
