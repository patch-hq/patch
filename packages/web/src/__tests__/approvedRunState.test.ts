import { describe, expect, it } from 'vitest';
import { approvedRunState } from '../chat/timeline/PermissionCard.js';
import type { ChatEventEntry } from '../stores/chatStore.js';

const perm = {
  seq: 5,
  kind: 'permission',
  tool: 'Bash',
  toolArgs: { command: 'ls' },
  requestId: 'r1',
  at: 0,
} as ChatEventEntry & { seq: number };
const call = (seq: number, args: unknown, callId = 'c1'): ChatEventEntry =>
  ({ seq, kind: 'tool_call', tool: 'Bash', toolArgs: args, callId, at: 0 }) as ChatEventEntry;
const result = (callId: string, isError?: boolean): ChatEventEntry =>
  ({
    seq: 7,
    kind: 'tool_result',
    tool: 'Bash',
    callId,
    at: 0,
    ...(isError ? { toolIsError: true } : {}),
  }) as ChatEventEntry;

describe('approvedRunState', () => {
  it('is null until the call arrives', () => {
    expect(approvedRunState([perm], perm)).toBeNull();
  });
  it('is running while the matching call has no result', () => {
    expect(approvedRunState([perm, call(6, { command: 'ls' })], perm)).toBe('running');
  });
  it('ignores calls with other arguments', () => {
    expect(approvedRunState([perm, call(6, { command: 'pwd' })], perm)).toBeNull();
  });
  it('is done or failed once the result lands', () => {
    const c = call(6, { command: 'ls' });
    expect(approvedRunState([perm, c, result('c1')], perm)).toBe('done');
    expect(approvedRunState([perm, c, result('c1', true)], perm)).toBe('failed');
  });
});
