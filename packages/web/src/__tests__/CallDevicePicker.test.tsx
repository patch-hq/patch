// The picker on the call bar (spec/07 § The call's audio devices).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { CallDevicePicker } from '../components/CallDevicePicker.js';
import * as callAudio from '../lib/callAudio.js';

const devices = {
  inputs: [
    { id: 'mic-a', label: 'MacBook Mic' },
    { id: 'mic-b', label: 'Buds Mic' },
  ],
  outputs: [
    { id: 'spk-a', label: 'MacBook Speakers' },
    { id: 'spk-b', label: 'Buds' },
  ],
  inputId: 'mic-a',
  outputId: 'spk-b',
  canChooseOutput: true,
};

describe('call device picker', () => {
  beforeEach(() => callAudio.useCallAudio.setState(devices));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('is not offered before the browser has listed any device', () => {
    callAudio.useCallAudio.setState({ ...devices, inputs: [], outputs: [] });
    render(<CallDevicePicker />);
    expect(screen.queryByTestId('voice-bar-devices')).toBeNull();
  });

  it('lights the devices the call is on, not what was last asked for', () => {
    render(<CallDevicePicker />);
    fireEvent.click(screen.getByTestId('voice-bar-devices'));
    const out = screen.getAllByTestId('call-output-item');
    expect(out.map((e) => e.hasAttribute('data-current'))).toEqual([false, true]);
    const inp = screen.getAllByTestId('call-input-item');
    expect(inp.map((e) => e.getAttribute('aria-checked'))).toEqual(['true', 'false']);
  });

  it('moves the call to the speaker or microphone pressed, and closes on Escape', async () => {
    const out = vi.spyOn(callAudio, 'chooseCallOutput').mockResolvedValue();
    const inp = vi.spyOn(callAudio, 'chooseCallInput').mockResolvedValue();
    render(<CallDevicePicker />);
    fireEvent.click(screen.getByTestId('voice-bar-devices'));
    fireEvent.click(screen.getAllByTestId('call-output-item')[0]!);
    fireEvent.click(screen.getAllByTestId('call-input-item')[1]!);
    await waitFor(() => expect(out).toHaveBeenCalledWith('spk-a'));
    expect(inp).toHaveBeenCalledWith('mic-b');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('voice-bar-device-menu')).toBeNull();
  });

  it('says so when the browser cannot choose an output', () => {
    callAudio.useCallAudio.setState({ ...devices, canChooseOutput: false });
    render(<CallDevicePicker />);
    fireEvent.click(screen.getByTestId('voice-bar-devices'));
    expect(screen.getByText(/system output only/)).toBeTruthy();
  });
});
