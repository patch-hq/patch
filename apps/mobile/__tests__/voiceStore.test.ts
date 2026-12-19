import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SWITCH_NOTICE_MAX_MS } from '@patch/wire/call-bar';
import { useVoiceStore } from '../src/stores/voiceStore';
import { clearCalls, seedCall, SELF } from './testUtils/calls';

beforeEach(() => {
  useVoiceStore.setState({
    incomingCall: null,
    activeSession: null,
    voiceNoteChatId: null,
    voiceNoteState: 'idle',
    voiceNoteTranscript: '',
    callMuted: false,
  });
  clearCalls();
});

describe('voiceStore', () => {
  it('startVoiceNote → state goes to recording', () => {
    useVoiceStore.getState().startVoiceNote('c1', 'tap');
    expect(useVoiceStore.getState().voiceNoteChatId).toBe('c1');
    expect(useVoiceStore.getState().voiceNoteState).toBe('recording');
  });

  it('endVoiceNote clears the overlay', () => {
    useVoiceStore.getState().startVoiceNote('c1', 'tap');
    useVoiceStore.getState().endVoiceNote();
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
    expect(useVoiceStore.getState().voiceNoteState).toBe('idle');
  });

  it('a new call resets mute', () => {
    useVoiceStore.getState().setMuted(true);
    seedCall('c');
    expect(useVoiceStore.getState().callMuted).toBe(false);
    expect(useVoiceStore.getState().activeSession?.chatId).toBe('c');
  });

  it('setIncoming sets/clears the incoming-call request', () => {
    useVoiceStore
      .getState()
      .setIncoming({ callId: 'call1', chatId: 'c1', message: 'hi', receivedAt: 1 });
    expect(useVoiceStore.getState().incomingCall).toEqual({
      callId: 'call1',
      chatId: 'c1',
      message: 'hi',
      receivedAt: 1,
    });
    useVoiceStore.getState().setIncoming(null);
    expect(useVoiceStore.getState().incomingCall).toBeNull();
  });

  it('setError sets/clears the call error', () => {
    useVoiceStore.getState().setError('mic failed');
    expect(useVoiceStore.getState().callError).toBe('mic failed');
    useVoiceStore.getState().setError(null);
    expect(useVoiceStore.getState().callError).toBeNull();
  });

  it('setCallPhase updates the live call phase', () => {
    useVoiceStore.getState().setCallPhase('thinking');
    expect(useVoiceStore.getState().callPhase).toBe('thinking');
  });

  it('setVoiceNoteState updates just the note state', () => {
    useVoiceStore.getState().setVoiceNoteState('sending');
    expect(useVoiceStore.getState().voiceNoteState).toBe('sending');
  });

  it('setVoiceNoteTranscript updates the live transcript', () => {
    useVoiceStore.getState().setVoiceNoteTranscript('hello world');
    expect(useVoiceStore.getState().voiceNoteTranscript).toBe('hello world');
  });

  it('setMuted toggles call mute', () => {
    useVoiceStore.getState().setMuted(true);
    expect(useVoiceStore.getState().callMuted).toBe(true);
    useVoiceStore.getState().setMuted(false);
    expect(useVoiceStore.getState().callMuted).toBe(false);
  });

  it('startVoiceNote records the mode (hold vs tap)', () => {
    useVoiceStore.getState().startVoiceNote('c1', 'hold');
    expect(useVoiceStore.getState().voiceNoteMode).toBe('hold');
  });
});

describe('voiceStore — call clock and note timer', () => {
  it('the call clock starts on the first phase past connecting, and only then', () => {
    const st = useVoiceStore.getState();
    seedCall('c1');
    expect(useVoiceStore.getState().callConnectedAt).toBeNull();
    st.setCallPhase('connecting');
    expect(useVoiceStore.getState().callConnectedAt).toBeNull();
    st.setCallPhase('listening');
    const at = useVoiceStore.getState().callConnectedAt;
    expect(at).not.toBeNull();
    st.setCallPhase('thinking');
    expect(useVoiceStore.getState().callConnectedAt).toBe(at);
    // A new session resets it.
    clearCalls();
    seedCall('c1', { callId: 'call-2' });
    expect(useVoiceStore.getState().callConnectedAt).toBeNull();
  });

  it('a note records when it started, and clears it when it ends', () => {
    useVoiceStore.getState().startVoiceNote('c1', 'tap');
    expect(useVoiceStore.getState().voiceNoteStartedAt).toEqual(expect.any(Number));
    useVoiceStore.getState().endVoiceNote();
    expect(useVoiceStore.getState().voiceNoteStartedAt).toBeNull();
  });

  it('records the address word a call opened with', () => {
    useVoiceStore.getState().setCallAddressWord('jarvis');
    expect(useVoiceStore.getState().callAddressWord).toBe('jarvis');
  });
});

describe('a call that moves to another chat', () => {
  it('shows the switch notice until its voice listens again, and for no longer than the cap', () => {
    vi.useFakeTimers();
    const record = seedCall('c1');
    useVoiceStore.getState().setCallPhase('listening');
    useVoiceStore
      .getState()
      .applyCallRecord({ ...record, chatId: 'c2', rev: record.rev + 1 }, SELF);
    expect(useVoiceStore.getState().callSwitchedTo).toMatchObject({ chatId: 'c2' });
    useVoiceStore.getState().setCallPhase('thinking');
    expect(useVoiceStore.getState().callSwitchedTo).not.toBeNull();
    useVoiceStore.getState().setCallPhase('listening');
    expect(useVoiceStore.getState().callSwitchedTo).toBeNull();
    useVoiceStore
      .getState()
      .applyCallRecord({ ...record, chatId: 'c3', rev: record.rev + 2 }, SELF);
    expect(useVoiceStore.getState().callSwitchedTo).toMatchObject({ chatId: 'c3' });
    vi.advanceTimersByTime(SWITCH_NOTICE_MAX_MS);
    expect(useVoiceStore.getState().callSwitchedTo).toBeNull();
    vi.useRealTimers();
  });
});
