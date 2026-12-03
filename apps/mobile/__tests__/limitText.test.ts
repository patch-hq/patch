// The mobile limit bar says what happens next for a paused chat, and offers
// Continue only where the user is the one who has to act (decision 25).
import { describe, expect, it } from 'vitest';
import type { LimitNext } from '@patch/wire';
import { limitText as limitBarText } from '../src/components/chat/status/useAwareItems';
import { creditPause } from '../src/lib/queueLabel';

const paused = (next: LimitNext, creditReturned?: boolean) => ({
  chatStatus: {
    state: 'paused',
    since: 0,
    limit: { scope: 'session', message: '', next, ...(creditReturned ? { creditReturned } : {}) },
  },
});

describe('limitBarText', () => {
  it('offers Continue once credit is back', () => {
    expect(limitBarText(paused('ask', true))).toEqual({
      text: 'Credit available again',
      canContinue: true,
    });
  });
  it('offers Continue for out of credit and for a provider switch, not for a host-run resume', () => {
    expect(limitBarText(paused('ask'))?.canContinue).toBe(true);
    expect(limitBarText(paused('switch_provider'))?.canContinue).toBe(true);
    expect(limitBarText(paused('resume_at_reset'))?.canContinue).toBe(false);
    expect(limitBarText(paused('other_account'))?.canContinue).toBe(false);
  });
  it('says nothing for a chat with no pause', () => {
    expect(limitBarText({ chatStatus: { state: 'idle', since: 0 } })).toBeNull();
  });
});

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
