// Render coverage for the foreground-only incoming-call surface (dev/JS
// fallback for when CallKeep's native UI isn't driving the call). Mounted at
// the root layout, it renders ONLY when the voice store has an incomingCall
// AND no activeSession is already underway. Accept answers the ringing call
// through startVoiceCall (the host's record then clears the sheet); decline is
// this phone's own.
//
// startVoiceCall is mocked so accept() doesn't reach into the real voice-call
// pipeline (network token mint) — this file only pins IncomingCallSheet's own
// render/handler logic, not the call-setup pipeline (that's voiceCall's own concern).

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, byLabel, hasText } from './testUtils/render';
import { IncomingCallSheet } from '../src/components/IncomingCallSheet';
import { useVoiceStore } from '../src/stores/voiceStore';
import { startVoiceCall } from '../src/lib/voiceCall';

vi.mock('../src/lib/voiceCall', () => ({
  startVoiceCall: vi.fn(),
}));

beforeEach(() => {
  useVoiceStore.setState({ incomingCall: null, activeSession: null });
  vi.mocked(startVoiceCall).mockClear();
});

describe('IncomingCallSheet — mount gating', () => {
  it('renders nothing when there is no incoming call', () => {
    const r = renderRN(<IncomingCallSheet />);
    expect(r.toJSON()).toBeNull();
  });

  it('renders nothing when a call is already active (even with an incoming call queued)', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c1',
        chatId: 'thread_manager',
        message: undefined,
        receivedAt: Date.now(),
      },
      activeSession: {
        sessionId: 's1',
        chatId: 'thread_manager',
        audioUrl: '/audio/s1',
        startedAt: Date.now(),
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    expect(r.toJSON()).toBeNull();
  });
});

describe('IncomingCallSheet — agent calls', () => {
  it('a call answered on its own never shows the sheet', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c1',
        chatId: 'thread_manager',
        message: 'Quick question',
        receivedAt: Date.now(),
        autoAnswer: true,
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    expect(r.toJSON()).toBeNull();
  });

  it('accepting opens the call with the reason the agent rang', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c1',
        chatId: 'thread_manager',
        message: 'The build is red; roll back?',
        receivedAt: Date.now(),
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    findHost(r.root, byLabel('Accept call')).props['onPress']();
    expect(startVoiceCall).toHaveBeenCalledWith('thread_manager', 'call', {
      answers: 'c1',
      callReason: 'The build is red; roll back?',
    });
  });
});

describe('IncomingCallSheet — rendering the incoming call', () => {
  it('shows the caption and the message body when a message is present', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c1',
        chatId: 'thread_manager',
        message: 'Quick check-in?',
        receivedAt: Date.now(),
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    expect(hasText(r.root, 'Manager is calling')).toBe(true);
    expect(hasText(r.root, 'Quick check-in?')).toBe(true);
  });

  it('omits the message line when there is no message', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c1',
        chatId: 'thread_manager',
        message: undefined,
        receivedAt: Date.now(),
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    expect(hasText(r.root, 'Manager is calling')).toBe(true);
    expect(hasText(r.root, 'Quick check-in?')).toBe(false);
  });
});

describe('IncomingCallSheet — accept', () => {
  it('answers the ringing call by starting the voice call on it', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c1',
        chatId: 'thread_manager',
        message: undefined,
        receivedAt: Date.now(),
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    findHost(r.root, byLabel('Accept call')).props.onPress();
    expect(startVoiceCall).toHaveBeenCalledWith('thread_manager', 'call', { answers: 'c1' });
  });
});

describe('IncomingCallSheet — decline', () => {
  it('clears the incoming call without starting a call', () => {
    useVoiceStore.setState({
      incomingCall: {
        callId: 'c2',
        chatId: 'thread_manager',
        message: undefined,
        receivedAt: Date.now(),
      },
    });
    const r = renderRN(<IncomingCallSheet />);
    findHost(r.root, byLabel('Decline call')).props.onPress();
    expect(startVoiceCall).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });
});
