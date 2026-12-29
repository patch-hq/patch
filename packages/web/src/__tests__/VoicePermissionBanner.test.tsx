// G5 — mid-voice permission prompt (spec/07 ## Permission prompts during
// voice). The banner only renders while a voice interaction is in flight, and
// offers Approve/Deny (tap) plus a "say yes / no" voice hint. A sensitive action is
// answered only by tapping.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { answerPermission } from '@patch/client';
import { VoicePermissionBanner } from '../components/VoicePermissionBanner.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { seedCall } from './helpers/calls.js';

vi.mock('@patch/client', async (load) => ({
  ...(await load<typeof import('@patch/client')>()),
  answerPermission: vi.fn(),
}));

describe('VoicePermissionBanner', () => {
  beforeEach(() => {
    vi.mocked(answerPermission).mockClear();
    useVoiceStore.setState({ note: null, call: null, permission: null });
  });

  it('is hidden when there is no permission OR no active voice interaction', () => {
    const { rerender } = render(<VoicePermissionBanner />);
    // permission set but NOT in a voice session → still hidden.
    act(() => {
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'Run rm?' },
      });
    });
    rerender(<VoicePermissionBanner />);
    expect(screen.queryByTestId('voice-permission')).toBeNull();
  });

  it('renders Approve/Deny without the say-yes/no hint while a voice note is active', () => {
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'Bash: rm -rf build' },
      });
    });
    render(<VoicePermissionBanner />);
    expect(screen.getByTestId('voice-permission')).toBeInTheDocument();
    expect(screen.getByTestId('voice-permission')).toHaveTextContent('rm -rf build');
    // A note is asked nothing aloud, so a spoken yes in it approves nothing.
    expect(screen.queryByTestId('voice-permission-voicehint')).toBeNull();
  });

  it('says a call can be answered yes or no', () => {
    act(() => {
      seedCall('c1');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    expect(screen.getByTestId('voice-permission-voicehint')).toHaveTextContent('say yes / no');
  });

  it('Approve tap emits approve and clears the banner', () => {
    act(() => {
      seedCall('c1');
      useVoiceStore.getState().setPermission({
        requestId: 'r9',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    fireEvent.click(screen.getByTestId('voice-permission-approve'));
    expect(answerPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r9', chatId: 'c1' }),
      'approve',
    );
    expect(useVoiceStore.getState().permission).toBeNull();
  });

  it('Deny tap emits deny', () => {
    act(() => {
      seedCall('c1');
      useVoiceStore.getState().setPermission({
        requestId: 'r9',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    fireEvent.click(screen.getByTestId('voice-permission-deny'));
    expect(answerPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r9', chatId: 'c1' }),
      'deny',
    );
  });

  it('pressing Y approves; pressing N denies', () => {
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    fireEvent.keyDown(window, { key: 'y' });
    expect(answerPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r1', chatId: 'c1' }),
      'approve',
    );
    expect(useVoiceStore.getState().permission).toBeNull();

    vi.mocked(answerPermission).mockClear();
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r2',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    fireEvent.keyDown(window, { key: 'N' });
    expect(answerPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r2', chatId: 'c1' }),
      'deny',
    );
  });

  it('ignores Y/N while typing in an input/textarea', () => {
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', bubbles: true }));
    expect(answerPermission).not.toHaveBeenCalled();
    document.body.removeChild(textarea);
  });

  it('shows a sensitive action whole, and only its buttons answer it', () => {
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'Pair a device to the account' },
        sensitive: {
          actionId: 'account.pair-device',
          area: 'account',
          title: 'Pair a device to the account',
          details: [{ label: 'Device', value: 'Old laptop', kind: 'text' }],
          canAlways: false,
        },
      });
    });
    render(<VoicePermissionBanner />);
    expect(screen.queryByTestId('voice-permission-voicehint')).toBeNull();
    expect(screen.getByTestId('voice-permission')).toHaveTextContent('Old laptop');
    fireEvent.keyDown(window, { key: 'y' });
    expect(answerPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('sensitive-approve'));
    expect(answerPermission).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r1', chatId: 'c1' }),
      'approve',
    );
    expect(useVoiceStore.getState().permission).toBeNull();
  });

  it('ignores unrelated keys', () => {
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    fireEvent.keyDown(window, { key: 'z' });
    expect(answerPermission).not.toHaveBeenCalled();
  });

  it('does not register a keydown listener when not in a voice session (even with a pending permission)', () => {
    act(() => {
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    render(<VoicePermissionBanner />);
    fireEvent.keyDown(window, { key: 'y' });
    expect(answerPermission).not.toHaveBeenCalled();
  });

  it('removes the keydown listener once the permission clears', () => {
    act(() => {
      useVoiceStore.getState().startNote('c1', 'ptt');
      useVoiceStore.getState().setPermission({
        requestId: 'r1',
        chatId: 'c1',
        request: { tool: 'Bash', args: {}, description: 'go?' },
      });
    });
    const { rerender } = render(<VoicePermissionBanner />);
    act(() => {
      useVoiceStore.getState().setPermission(null);
    });
    rerender(<VoicePermissionBanner />);
    fireEvent.keyDown(window, { key: 'y' });
    expect(answerPermission).not.toHaveBeenCalled();
  });
});
