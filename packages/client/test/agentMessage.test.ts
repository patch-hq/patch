import type { VoiceHandoffView } from '@patch/wire/rows';
import { describe, expect, it, vi } from 'vitest';
import { agentMessageLabel, handoffStateLabel, toastAction } from '../src/index.js';

describe('agentMessageLabel', () => {
  it('names the direction for one recipient', () => {
    expect(agentMessageLabel('sent', 0)).toBe('Sent to');
    expect(agentMessageLabel('from', 0)).toBe('From');
  });

  it('counts the first target and the extras when there are several', () => {
    expect(agentMessageLabel('sent', 2)).toBe('Sent to 3 agents:');
  });
});

describe('toastAction', () => {
  it('prefers the named action over retry', () => {
    const run = vi.fn();
    expect(toastAction({ action: { label: 'Open', run }, retry: vi.fn() })).toEqual({
      label: 'Open',
      run,
    });
  });

  it('turns a retry into a Retry action', () => {
    const retry = vi.fn();
    expect(toastAction({ action: null, retry })).toEqual({ label: 'Retry', run: retry });
  });

  it('is null with neither', () => {
    expect(toastAction({})).toBeNull();
  });
});

describe('handoffStateLabel', () => {
  const base = { handoffId: 'h', rowSeq: 0, request: '', seq: 0, sentAt: 1_000 };
  const view = (
    v: Partial<VoiceHandoffView> & Pick<VoiceHandoffView, 'state'>,
  ): VoiceHandoffView => ({
    ...base,
    ...v,
  });
  it('reads each state at the given time', () => {
    expect(handoffStateLabel(undefined, 0)).toBeNull();
    expect(handoffStateLabel(view({ state: 'waiting' }), 0)).toBe('waiting');
    expect(handoffStateLabel(view({ state: 'working' }), 25_000)).toBe('working 0:24');
    expect(handoffStateLabel({ ...base, state: 'answered', endedAt: 126_000 }, 0)).toBe(
      'answered in 2m 05s',
    );
    expect(handoffStateLabel(view({ state: 'failed' }), 0)).toBe('failed');
  });

  it('uses the time the agent took the request, and counts hours', () => {
    expect(handoffStateLabel(view({ state: 'working', startedAt: 5_000 }), 3_665_000)).toBe(
      'working 1:01:00',
    );
    expect(handoffStateLabel(view({ state: 'answered', endedAt: 3_721_000 }), 0)).toBe(
      'answered in 1h 02m',
    );
    expect(handoffStateLabel(view({ state: 'answered', endedAt: 39_000 }), 0)).toBe(
      'answered in 38s',
    );
    expect(handoffStateLabel(view({ state: 'answered' }), 0)).toBe('answered in 0s');
  });
});
