import { describe, expect, it } from 'vitest';
import {
  IDLE_CONFIRM,
  isPendingConfirm,
  pendingConfirmReduce as reduce,
  type PendingConfirm,
} from '../src/pending-confirm.js';

describe('pending confirm', () => {
  it('goes idle → pending → settled when the host agrees', () => {
    const pending = reduce<string>(IDLE_CONFIRM, { type: 'request', value: 'opus' });
    expect(pending).toEqual({ status: 'pending', value: 'opus' });
    expect(reduce(pending, { type: 'observed' })).toEqual({ status: 'settled', value: 'opus' });
  });

  it('fails when the wait runs out', () => {
    const pending = reduce<string | null>(IDLE_CONFIRM, { type: 'request', value: null });
    expect(reduce(pending, { type: 'expire' })).toEqual({ status: 'failed', value: null });
  });

  it('ignores a late observation or expiry once it is no longer pending', () => {
    const settled: PendingConfirm<number> = { status: 'settled', value: 1 };
    expect(reduce(settled, { type: 'expire' })).toBe(settled);
    expect(reduce(IDLE_CONFIRM, { type: 'observed' })).toBe(IDLE_CONFIRM);
  });

  it('a new request replaces the pending value', () => {
    const first = reduce<string>(IDLE_CONFIRM, { type: 'request', value: 'a' });
    expect(reduce(first, { type: 'request', value: 'b' })).toEqual({
      status: 'pending',
      value: 'b',
    });
  });

  it('clear returns to idle from any state', () => {
    expect(reduce<string>({ status: 'failed', value: 'x' }, { type: 'clear' })).toBe(IDLE_CONFIRM);
  });

  it('only a pending state counts as pending', () => {
    expect(isPendingConfirm<string>({ status: 'pending', value: 'x' })).toBe(true);
    expect(isPendingConfirm<string>({ status: 'settled', value: 'x' })).toBe(false);
    expect(isPendingConfirm(IDLE_CONFIRM)).toBe(false);
  });
});
