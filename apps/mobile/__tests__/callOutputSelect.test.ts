// Picking an output (spec/07 § The call is a phone call): the request goes to
// Android, and a refusal is shown rather than swallowed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../src/stores/uiStore';
import { useVoiceStore } from '../src/stores/voiceStore';
import { clearCalls, seedCall } from './testUtils/calls';
import { toastText } from './helpers/errorTitle';

const { selectOutput } = vi.hoisted(() => ({ selectOutput: vi.fn(async (_id: string) => {}) }));
vi.mock('../src/lib/voiceAudioService', () => ({ selectOutput }));

import { selectCallOutput } from '../src/lib/callControls';

beforeEach(() => {
  selectOutput.mockReset();
  selectOutput.mockResolvedValue(undefined);
  clearCalls();
  useUiStore.setState({ errors: [] });
});

describe('selectCallOutput', () => {
  it('asks Android to move the call to the output', () => {
    seedCall('c');
    selectCallOutput('bt-1');
    expect(selectOutput).toHaveBeenCalledWith('bt-1');
  });

  it('is pending until Android reports an output, and not when the call is already on it', () => {
    seedCall('c');
    const outputs = {
      outputs: [
        { id: 'a', name: 'A', kind: 'speaker' as const },
        { id: 'b', name: 'B', kind: 'bluetooth' as const },
      ],
      current: 'a',
    };
    useVoiceStore.getState().setCallOutputs(outputs);
    selectCallOutput('a');
    expect(selectOutput).not.toHaveBeenCalled();
    selectCallOutput('b');
    expect(useVoiceStore.getState().callOutputPending).toBe('b');
    useVoiceStore.getState().setCallOutputs({ ...outputs, current: 'b' });
    expect(useVoiceStore.getState().callOutputPending).toBeNull();
  });

  it('is no longer pending once Android has answered the request', async () => {
    seedCall('c');
    selectCallOutput('bt-1');
    expect(useVoiceStore.getState().callOutputPending).toBe('bt-1');
    await vi.waitFor(() => expect(useVoiceStore.getState().callOutputPending).toBeNull());
  });

  it('does nothing with no call', () => {
    expect(useVoiceStore.getState().activeSession).toBeNull();
    selectCallOutput('bt-1');
    expect(selectOutput).not.toHaveBeenCalled();
  });

  it('shows the error when Android refuses', async () => {
    seedCall('c');
    selectOutput.mockRejectedValueOnce(new Error('Android refused to move the call (4)'));
    selectCallOutput('bt-1');
    await vi.waitFor(() => expect(useVoiceStore.getState().callOutputPending).toBeNull());
    const errors = useUiStore.getState().errors;
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0])).toContain('Android refused to move the call');
    expect(toastText(errors[0]!)).toBeTruthy();
    expect(useVoiceStore.getState().callOutputPending).toBeNull();
  });
});
