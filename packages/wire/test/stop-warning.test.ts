import { describe, expect, it } from 'vitest';
import { stopWarning } from '../src/stop-warning.js';

describe('stopWarning', () => {
  it.each([null, undefined, 0])('is null with %s sub-agents', (n) => {
    expect(stopWarning(n)).toBeNull();
  });

  it('names one sub-agent', () => {
    expect(stopWarning(1)?.message).toBe('Stopping also kills 1 running sub-agent.');
  });

  it('names several', () => {
    expect(stopWarning(3)?.message).toBe('Stopping also kills 3 running sub-agents.');
  });
});
