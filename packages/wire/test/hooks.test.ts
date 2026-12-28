// Hook check outcomes, aggregateHookDecision and hookGateMatches (spec/20-hooks.md).

import { describe, it, expect } from 'vitest';
import {
  HookCheckOutcome,
  aggregateHookDecision,
  hookGateMatches,
  type HookRunResult,
  type HookCheckContext,
} from '../src/hooks.js';

describe('HookCheckOutcome', () => {
  it('advise requires analysis', () => {
    expect(HookCheckOutcome.safeParse({ decision: 'advise' }).success).toBe(false);
    expect(HookCheckOutcome.safeParse({ decision: 'advise', analysis: 'why' }).success).toBe(true);
  });
  it('block requires analysis', () => {
    expect(HookCheckOutcome.safeParse({ decision: 'block' }).success).toBe(false);
  });
});

describe('hookGateMatches', () => {
  const ctx: HookCheckContext = {
    message: 'hi',
    chatId: 'c1',
    folder: '/work',
    hostId: 'd1',
    specialThread: false,
  };

  it('an empty gate matches everything ordinary', () => {
    expect(hookGateMatches({}, ctx)).toBe(true);
  });

  it('null allow-lists mean no restriction', () => {
    expect(hookGateMatches({ hosts: null, folders: null, chatIds: null }, ctx)).toBe(true);
  });

  it('every axis must clear for a match', () => {
    expect(hookGateMatches({ hosts: ['d1'], folders: ['/work'], chatIds: ['c1'] }, ctx)).toBe(true);
    expect(hookGateMatches({ hosts: ['d2'] }, ctx)).toBe(false);
  });

  it('specialThreads axis', () => {
    expect(hookGateMatches({}, { ...ctx, specialThread: true })).toBe(false);
    expect(hookGateMatches({ specialThreads: true }, { ...ctx, specialThread: true })).toBe(true);
    expect(hookGateMatches({ specialThreads: true }, ctx)).toBe(false);
  });
});

describe('aggregateHookDecision', () => {
  const ok = (
    decision: 'pass' | 'advise' | 'block',
    extra: Partial<HookRunResult> = {},
  ): HookRunResult => ({
    hookId: 'h',
    hookName: 'h',
    status: 'ok',
    decision,
    durationMs: 1,
    ...extra,
  });

  it('empty results is pass', () => {
    expect(aggregateHookDecision([])).toBe('pass');
  });

  it('any advise (no block/failed) is advise', () => {
    expect(aggregateHookDecision([ok('pass'), ok('advise')])).toBe('advise');
  });

  it('any block wins over advise', () => {
    expect(aggregateHookDecision([ok('advise'), ok('block')])).toBe('block');
  });

  it('a failed/timeout result never holds the message — it advises', () => {
    const failed: HookRunResult = { hookId: 'h', hookName: 'h', status: 'failed', durationMs: 1 };
    expect(aggregateHookDecision([ok('pass'), failed])).toBe('advise');
    const timeout: HookRunResult = { hookId: 'h', hookName: 'h', status: 'timeout', durationMs: 1 };
    expect(aggregateHookDecision([ok('advise'), timeout])).toBe('advise');
    expect(aggregateHookDecision([ok('block'), timeout])).toBe('block');
  });
});
