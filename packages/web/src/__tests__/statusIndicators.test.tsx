// Favicon + tray icon go orange while any agent is working, and back when idle;
// a call live on the window outranks it, in the favicon and in the menu bar.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { callIndicatorLabel, useStatusIndicators } from '../lib/statusIndicators.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

function Host(): null {
  useStatusIndicators();
  return null;
}

function row(chatId: string, over: Partial<ChatRow>): ChatRow {
  return {
    chatId,
    hostId: 'd1',
    status: 'active',
    chatStatus: { state: 'idle', since: 0 },
    pendingPermissions: [],
    ...over,
  } as ChatRow;
}

const icon = (): string =>
  document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.getAttribute('href')!;

describe('agent working indicator', () => {
  const setAgentWorking = vi.fn();
  const setCall = vi.fn();
  let endCall: (() => void) | null = null;
  beforeEach(() => {
    document.head.innerHTML = '<link rel="icon" href="/app/favicon.svg" />';
    (window as unknown as { patch: unknown }).patch = {
      setAgentWorking,
      setCall,
      onEndCall: (cb: () => void) => {
        endCall = cb;
        return () => {
          endCall = null;
        };
      },
    };
    setAgentWorking.mockClear();
    setCall.mockClear();
    useChatStore.setState({ chats: {} });
    useVoiceStore.setState({ call: null, session: null });
  });
  afterEach(() => {
    cleanup();
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('is idle with no working chat', () => {
    render(<Host />);
    expect(icon()).toBe('/app/favicon.svg');
    expect(setAgentWorking).toHaveBeenLastCalledWith(false);
  });

  it('turns orange while a chat is working and returns when it stops', () => {
    render(<Host />);
    act(() => {
      useChatStore.setState({
        chats: { a: row('a', { chatStatus: { state: 'running', since: 0 } } as Partial<ChatRow>) },
      });
    });
    expect(icon()).toBe('/app/favicon-working.svg');
    expect(setAgentWorking).toHaveBeenLastCalledWith(true);
    act(() => {
      useChatStore.setState({
        chats: { a: row('a', { chatStatus: { state: 'idle', since: 0 } }) },
      });
    });
    expect(icon()).toBe('/app/favicon.svg');
    expect(setAgentWorking).toHaveBeenLastCalledWith(false);
  });

  it('ignores an archived chat', () => {
    render(<Host />);
    act(() => {
      useChatStore.setState({
        chats: {
          a: row('a', {
            chatStatus: { state: 'running', since: 0 },
            status: 'archived',
          } as Partial<ChatRow>),
        },
      });
    });
    expect(icon()).toBe('/app/favicon.svg');
  });

  it('a call outranks working: the call favicon, and the menu bar is told the call and its chat', () => {
    useChatStore.setState({
      chats: {
        a: row('a', {
          name: 'kitchen',
          chatStatus: { state: 'running', since: 0 },
        } as Partial<ChatRow>),
      },
    });
    render(<Host />);
    expect(setCall).toHaveBeenLastCalledWith(null);
    act(() => useVoiceStore.getState().startCall('a', 'call'));
    expect(icon()).toBe('/app/favicon-call.svg');
    expect(setCall).toHaveBeenLastCalledWith({ label: 'Connecting', chat: 'kitchen' });
    act(() => useVoiceStore.getState().setCallPhase('listening'));
    expect(setCall).toHaveBeenLastCalledWith({ label: 'On call', chat: 'kitchen' });
    act(() => useVoiceStore.getState().endCall());
    expect(icon()).toBe('/app/favicon-working.svg');
    expect(setCall).toHaveBeenLastCalledWith(null);
  });

  it('the menu bar’s End call hangs up the call this window holds', () => {
    render(<Host />);
    act(() => useVoiceStore.getState().startCall('a', 'call'));
    expect(endCall).not.toBeNull();
    act(() => endCall!());
    expect(useVoiceStore.getState().call).toBeNull();
  });
});

describe('call indicator label', () => {
  const base = { paused: null, reconnecting: false, phase: 'listening', mode: 'call' } as const;
  it('names what the line is doing, and nothing with no call', () => {
    expect(callIndicatorLabel(null)).toBeNull();
    expect(callIndicatorLabel(base)).toBe('On call');
    expect(callIndicatorLabel({ ...base, phase: 'connecting' })).toBe('Connecting');
    expect(callIndicatorLabel({ ...base, reconnecting: true })).toBe('Lost contact');
    expect(callIndicatorLabel({ ...base, paused: 'button' })).toBe('Call paused');
    expect(callIndicatorLabel({ ...base, mode: 'hands-free' })).toBe('Hands-free');
  });
});
