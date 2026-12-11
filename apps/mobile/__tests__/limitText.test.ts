import { describe, expect, it } from 'vitest';
import { creditPause } from '@patch/wire';

describe('creditPause', () => {
  it('promises no resume time for a pause that waits on the user', () => {
    const row = {
      chatStatus: {
        state: 'paused',
        reason: 'session',
        resetsAt: 5_000,
        limit: { next: 'switch_provider' as const },
      },
    };
    expect(creditPause(row)).toEqual({ kind: 'limit', scope: 'session', resetsAt: null });
    expect(
      creditPause({ chatStatus: { ...row.chatStatus, limit: { next: 'resume_at_reset' } } }),
    ).toEqual({ kind: 'limit', scope: 'session', resetsAt: 5_000 });
  });
});
