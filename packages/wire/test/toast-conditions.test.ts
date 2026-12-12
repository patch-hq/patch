import { describe, it, expect } from 'vitest';
import { conditionCausing, failureStatus } from '../src/toast-conditions.js';

describe('toast conditions', () => {
  it('reads the HTTP status a failure carries', () => {
    expect(failureStatus(Object.assign(new Error('x'), { status: 401 }))).toBe(401);
    expect(failureStatus(new Error('x'))).toBeUndefined();
    expect(failureStatus('unauthenticated')).toBeUndefined();
    expect(failureStatus(undefined)).toBeUndefined();
  });

  it('a server too old to renew causes the 401s, and nothing else', () => {
    expect(conditionCausing(['serverTooOld'], 401)).toBe('serverTooOld');
    expect(conditionCausing(['serverTooOld'], 500)).toBeNull();
    expect(conditionCausing(['serverTooOld'], undefined)).toBeNull();
    expect(conditionCausing([], 401)).toBeNull();
  });
});
