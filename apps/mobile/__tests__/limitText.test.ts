import { describe, expect, it } from 'vitest';
import { creditPause } from '@patch/wire';

describe('creditPause', () => {
  it('carries the stated reset time of a credit wait', () => {
    const row = { chatStatus: { state: 'paused', reason: 'session', resetsAt: 5_000 } };
    expect(creditPause(row)).toEqual({ kind: 'limit', scope: 'session', resetsAt: 5_000 });
  });
});
