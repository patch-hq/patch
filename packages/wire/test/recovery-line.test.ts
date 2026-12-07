import { describe, expect, it } from 'vitest';
import { isInterruption, RecoveryLine, recoveryLabel } from '../src/index.js';

describe('recovery lines', () => {
  it('word every line from one place', () => {
    const words = (l: RecoveryLine): string => recoveryLabel(l);
    expect(words({ kind: 'retrying', reason: 'error', attempt: 2, of: 3 })).toBe(
      'Provider error, retrying (attempt 2 of 3)',
    );
    expect(words({ kind: 'retrying', reason: 'overloaded', attempt: 4 })).toBe(
      'Provider overloaded, retrying (attempt 4)',
    );
    expect(words({ kind: 'retrying', reason: 'limit_lifted' })).toBe(
      'Usage limit lifted, retrying',
    );
    expect(words({ kind: 'retrying', reason: 'manual' })).toBe('Retrying now');
    expect(words({ kind: 'retrying', reason: 'restart' })).toBe('Host restarted, retrying');
  });

  it('read an interruption from its typed form, and from the words older records hold', () => {
    expect(isInterruption({ recovery: { kind: 'interrupted' } })).toBe(true);
    expect(isInterruption({ content: 'Turn interrupted by restart' })).toBe(true);
    expect(
      isInterruption({ content: 'Retrying now', recovery: { kind: 'retrying', reason: 'manual' } }),
    ).toBe(false);
  });

  it('reject a retrying line with an unknown reason', () => {
    expect(RecoveryLine.safeParse({ kind: 'retrying', reason: 'because' }).success).toBe(false);
  });
});
