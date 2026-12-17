import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceStore, type CallOutput, type CallOutputs } from '../src/stores/voiceStore';
import { headsetChange, waitForCallOutputs } from '../src/lib/callOutputs';
import { clearCalls, seedCall } from './testUtils/calls';

const earpiece: CallOutput = { id: 'e', name: 'Earpiece', kind: 'earpiece' };
const speaker: CallOutput = { id: 's', name: 'Speaker', kind: 'speaker' };
const buds: CallOutput = { id: 'b1', name: 'Buds', kind: 'bluetooth' };
const wired: CallOutput = { id: 'w', name: 'Wired', kind: 'wired' };
const offered = (outputs: CallOutput[], current = 'e'): CallOutputs => ({ outputs, current });

describe('waitForCallOutputs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearCalls();
    useVoiceStore.getState().setCallOutputs(null);
    seedCall('c');
  });
  afterEach(() => vi.useRealTimers());

  it('waits until Android reports, then resolves', async () => {
    let done = false;
    const p = waitForCallOutputs().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2000);
    expect(done).toBe(false);
    useVoiceStore.getState().setCallOutputs(offered([earpiece]));
    await p;
    expect(done).toBe(true);
  });

  it('resolves at once when already reported', async () => {
    useVoiceStore.getState().setCallOutputs(offered([earpiece]));
    await expect(waitForCallOutputs()).resolves.toBeUndefined();
  });

  it('is an error when Android never reports', async () => {
    const p = waitForCallOutputs(1000);
    const assertion = expect(p).rejects.toThrow('did not report');
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('is an error, not a hang, when the call ends first', async () => {
    const p = waitForCallOutputs();
    const assertion = expect(p).rejects.toThrow('ended before');
    useVoiceStore.setState({ activeSession: null });
    await assertion;
  });
});

describe('headsetChange', () => {
  it('knows nothing has left before the first report', () => {
    expect(headsetChange(null, offered([earpiece, buds]))).toBeNull();
  });

  it('a headset leaving the offered outputs is "left", whatever else is offered', () => {
    expect(headsetChange(offered([earpiece, speaker, buds]), offered([earpiece, speaker]))).toBe(
      'left',
    );
    expect(headsetChange(offered([earpiece, wired]), offered([earpiece]))).toBe('left');
  });

  it('a headset joining is "arrived"', () => {
    expect(headsetChange(offered([earpiece]), offered([earpiece, buds]))).toBe('arrived');
  });

  it('one of several headsets leaving counts, the others staying', () => {
    const second = { ...buds, id: 'b2' };
    expect(headsetChange(offered([earpiece, buds, second]), offered([earpiece, second]))).toBe(
      'left',
    );
  });

  it('changes that touch no headset, and the current output moving, are nothing', () => {
    expect(headsetChange(offered([earpiece]), offered([earpiece, speaker]))).toBeNull();
    expect(headsetChange(offered([earpiece, buds]), offered([earpiece, buds], 'b1'))).toBeNull();
  });
});
