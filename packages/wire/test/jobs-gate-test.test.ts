import { describe, expect, it } from 'vitest';
import { JobGateTestBody, JobGateTestResult } from '../src/jobs.js';

const gate = { hostId: 'h1', folder: '/tmp', command: 'true' };

describe('gate-test wire shapes', () => {
  it('takes a gate and nothing else', () => {
    expect(JobGateTestBody.safeParse({ gate }).success).toBe(true);
    expect(JobGateTestBody.safeParse({ gate, extra: 1 }).success).toBe(false);
    expect(JobGateTestBody.safeParse({}).success).toBe(false);
    expect(JobGateTestBody.safeParse({ gate: { ...gate, command: '' } }).success).toBe(false);
  });
  it('answers run, skip or broken', () => {
    for (const result of ['run', 'skip', 'broken']) {
      expect(JobGateTestResult.safeParse({ result, exitCode: null, stdout: '' }).success).toBe(
        true,
      );
    }
    expect(JobGateTestResult.safeParse({ result: 'hold', exitCode: 1, stdout: '' }).success).toBe(
      false,
    );
    expect(
      JobGateTestResult.safeParse({ result: 'skip', reason: 'x', exitCode: 1, stdout: 'x' })
        .success,
    ).toBe(true);
    expect(JobGateTestResult.safeParse({ result: 'run', stdout: '' }).success).toBe(false);
  });
});
