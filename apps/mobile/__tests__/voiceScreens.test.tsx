// Patch Voice's screens (spec/07 § Voice-only app → What it shows).

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { VoiceChats } from '../src/voice/VoiceChats';
import { VoiceCall } from '../src/voice/VoiceCall';
import { VoiceFirstRun, FIRST_RUN_STEPS } from '../src/voice/VoiceFirstRun';
import { placeCall } from '../src/voice/placeCall';
import { noteCallStart } from '../src/voice/callWords';
import {
  renderRN,
  renderRNWithNodeMock,
  findHost,
  findAllHost,
  queryHost,
  byTestId,
  hasText,
  actAsync,
  actSync,
  flush,
} from './testUtils/render';
import { type ChatRow, useChatStore } from '@patch/client';
import { useVoiceStore } from '../src/stores/voiceStore';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';

const startCall = vi.fn();
const startVoiceCall = vi.fn();
const panel = {
  endVoiceCall: vi.fn(),
  resumeVoiceCall: vi.fn(),
  retryVoiceCall: vi.fn(),
  setCallMode: vi.fn(),
  setCallMuted: vi.fn(),
  selectCallOutput: vi.fn(),
  pauseVoiceCall: vi.fn(),
};
vi.mock('../src/lib/voiceCall', () => ({
  startCall: (id: string) => startCall(id),
  startVoiceCall: (id: string, mode: string) => startVoiceCall(id, mode),
  endVoiceCall: (...a: unknown[]) => panel.endVoiceCall(...a),
  resumeVoiceCall: (...a: unknown[]) => panel.resumeVoiceCall(...a),
  retryVoiceCall: (...a: unknown[]) => panel.retryVoiceCall(...a),
  setCallMode: (m: string) => panel.setCallMode(m),
  setCallMuted: (m: boolean) => panel.setCallMuted(m),
  selectCallOutput: (id: string) => panel.selectCallOutput(id),
  pauseVoiceCall: (...a: unknown[]) => panel.pauseVoiceCall(...a),
}));

const row = (id: string, over: Partial<ChatRow> = {}): ChatRow =>
  ({
    chatId: id,
    name: `Chat ${id}`,
    hostId: 'h1',
    folder: '/work/garden',
    status: 'active',
    hidden: false,
    snoozedUntil: null,
    lastUpdated: 0,
    ...over,
  }) as ChatRow;

beforeEach(() => {
  __resetRouterMock();
  startCall.mockReset();
  startVoiceCall.mockReset();
  useVoiceStore.setState({
    activeSession: null,
    callPlacing: false,
    callLive: '',
    callOutputs: null,
    callOutputPending: null,
  });
  useChatStore.setState({
    chats: {
      a: row('a', { lastUpdated: 1 }),
      b: row('b', { lastUpdated: 2, chatStatus: { state: 'running' } as never }),
      hid: row('hid', { hidden: true }),
      [SPECIAL_THREAD_IDS.manager]: row(SPECIAL_THREAD_IDS.manager, { name: 'Manager' }),
    },
    timelines: {},
  });
});

describe('placeCall', () => {
  it('is null when no call began', async () => {
    expect(await placeCall('a', 'call')).toBeNull();
    expect(startCall).toHaveBeenCalledWith('a');
  });
  it('is the chat once a call is being placed, and the call already on the line wins', async () => {
    startVoiceCall.mockImplementation(() => useVoiceStore.setState({ callPlacing: true }));
    expect(await placeCall('a', 'hands-free')).toBe('a');
    expect(startVoiceCall).toHaveBeenCalledWith('a', 'hands-free');
    useVoiceStore.setState({
      activeSession: { callId: 'c', sessionId: '', chatId: 'b', audioUrl: '', startedAt: 1 },
    });
    expect(await placeCall('a', 'call')).toBe('b');
  });
});

describe('VoiceChats', () => {
  it('lists the Manager card and chats latest first with a running dot, and calls', async () => {
    startCall.mockImplementation(() => useVoiceStore.setState({ callPlacing: true }));
    const r = renderRN(<VoiceChats />);
    expect(queryHost(r.root, byTestId('voice-manager-card'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('voice-chat-hid'))).toBeNull();
    const ids = findAllHost(
      r.root,
      (n) =>
        String(n.props.testID ?? '').startsWith('voice-chat-') &&
        !String(n.props.testID).includes('running'),
    ).map((n) => n.props.testID);
    expect(ids).toEqual(['voice-chat-b', 'voice-chat-a']);
    expect(queryHost(r.root, byTestId('voice-chat-running-b'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('voice-chat-running-a'))).toBeNull();
    expect(hasText(r.root, 'garden · ')).toBe(false);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-call-a')).props.onPress();
      await flush();
    });
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/voice/call',
      params: { chatId: 'a' },
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-settings-open')).props.onPress();
    });
    expect(routerMock.push).toHaveBeenCalledWith('/voice/settings');
  });

  it('does not open the call screen when no call began', async () => {
    const r = renderRN(<VoiceChats />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-manager-call')).props.onPress();
      await flush();
    });
    expect(routerMock.push).not.toHaveBeenCalled();
  });
});

describe('VoiceCall', () => {
  it('shows this call only, with the live line', () => {
    __setLocalSearchParams({ chatId: 'a' });
    useActiveChatStore.getState().setActiveChat('a');
    useVoiceStore.setState({
      activeSession: {
        callId: 'call-1',
        sessionId: 's',
        chatId: 'a',
        audioUrl: '',
        startedAt: 100,
      },
      callLive: 'And when should I sow them',
    });
    noteCallStart('call-1', { seq: 5, at: 100 });
    useChatStore.setState({
      timelines: {
        a: [
          { kind: 'message', role: 'user', content: 'earlier', seq: 4 },
          { kind: 'message', role: 'user', content: 'Which bed?', seq: 6, key: 'k1' },
          { kind: 'message', role: 'assistant', content: 'The back bed.', seq: 7, key: 'k2' },
        ] as never,
      },
    });
    const r = renderRN(<VoiceCall />);
    expect(hasText(r.root, 'earlier')).toBe(false);
    expect(hasText(r.root, 'Which bed?')).toBe(true);
    expect(hasText(r.root, 'The back bed.')).toBe(true);
    expect(hasText(r.root, 'And when should I sow them')).toBe(true);
    expect(hasText(r.root, 'Chat a')).toBe(true);
    expect(queryHost(r.root, byTestId('voice-composer'))).toBeNull();
  });

  it('shows no words when the call on the line is another chat', () => {
    __setLocalSearchParams({ chatId: 'a' });
    useActiveChatStore.getState().setActiveChat('a');
    useVoiceStore.setState({
      activeSession: { callId: 'x', sessionId: '', chatId: 'b', audioUrl: '', startedAt: 1 },
    });
    useChatStore.setState({
      timelines: { a: [{ kind: 'message', role: 'user', content: 'hi', seq: 1 }] as never },
    });
    expect(hasText(renderRN(<VoiceCall />).root, 'hi')).toBe(false);
  });
});

describe('the call panel on the call screen', () => {
  const session = { callId: 'c', sessionId: 's', chatId: 'a', audioUrl: '', startedAt: 1 };
  const press = (r: ReturnType<typeof renderRN>, id: string) =>
    findHost(r.root, byTestId(id)).props.onPress();
  beforeEach(() => {
    __setLocalSearchParams({ chatId: 'a' });
    useActiveChatStore.getState().setActiveChat('a');
    Object.values(panel).forEach((f) => f.mockReset());
  });

  it('is the wave, timer, Pause, Call | Hands-free and End of the design, and each works', () => {
    useVoiceStore.setState({
      activeSession: session,
      callPhase: 'listening',
      callConnectedAt: Date.now(),
      callMuted: false,
      callMode: 'call',
      callError: null,
      callPaused: null,
    });
    const r = renderRN(<VoiceCall />);
    expect(queryHost(r.root, byTestId('call-wave'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('call-timer'))).not.toBeNull();
    expect(hasText(r.root, 'Pause')).toBe(true);
    expect(hasText(r.root, 'Mute')).toBe(false);
    expect(hasText(r.root, 'Call')).toBe(true);
    expect(hasText(r.root, 'Hands-free')).toBe(true);
    expect(queryHost(r.root, byTestId('call-strip'))).toBeNull();
    press(r, 'call-pause');
    expect(panel.pauseVoiceCall).toHaveBeenCalled();
    press(r, 'call-mode-hands-free');
    expect(panel.setCallMode).toHaveBeenCalledWith('hands-free');
    press(r, 'call-mode-call');
    expect(panel.setCallMode).toHaveBeenCalledWith('call');
    press(r, 'call-end');
    expect(panel.endVoiceCall).toHaveBeenCalled();
  });

  describe('output picker', () => {
    const outputs = {
      outputs: [
        { id: 'e', name: 'Earpiece', kind: 'earpiece' as const },
        { id: 's', name: 'Speaker', kind: 'speaker' as const },
        { id: 'b', name: 'Pixel Buds Pro 2', kind: 'bluetooth' as const },
      ],
      current: 'b',
    };
    const live = {
      activeSession: session,
      callPhase: 'listening' as const,
      callConnectedAt: Date.now(),
      callMuted: false,
      callMode: 'call' as const,
      callError: null,
      callPaused: null,
    };
    const button = (r: ReturnType<typeof renderRN>) => findHost(r.root, byTestId('call-output'));

    it('is not offered before Android has reported where the call is', () => {
      useVoiceStore.setState({ ...live, callOutputs: null });
      const r = renderRN(<VoiceCall />);
      expect(queryHost(r.root, byTestId('call-output'))).toBeNull();
    });

    it('names the output the call is on, lists every output and moves the call on a pick', () => {
      useVoiceStore.setState({ ...live, callOutputs: outputs });
      const r = renderRN(<VoiceCall />);
      expect(button(r).props['accessibilityLabel']).toBe('Audio output: Pixel Buds Pro 2');
      expect(hasText(button(r), 'Pixel Buds Pro 2')).toBe(true);
      expect(queryHost(r.root, byTestId('anchored-menu-card'))).toBeNull();
      actSync(() => button(r).props['onPress']());
      const card = findHost(r.root, byTestId('anchored-menu-card'));
      for (const label of ['Phone', 'Speaker', 'Pixel Buds Pro 2'])
        expect(hasText(card, label)).toBe(true);
      const option = (id: string) => findHost(r.root, byTestId(`call-output-option-${id}`));
      expect(option('b').props['accessibilityState']).toEqual({ disabled: false, selected: true });
      expect(option('s').props['accessibilityState']).toEqual({ disabled: false, selected: false });
      actSync(() => option('s').props['onPress']());
      expect(panel.selectCallOutput).toHaveBeenCalledWith('s');
      expect(queryHost(r.root, byTestId('anchored-menu-card'))).toBeNull();
      // Lit from what Android reports, not from what was asked.
      expect(button(r).props['accessibilityLabel']).toBe('Audio output: Pixel Buds Pro 2');
      actSync(() => useVoiceStore.getState().setCallOutputs({ ...outputs, current: 's' }));
      expect(button(r).props['accessibilityLabel']).toBe('Audio output: Speaker');
    });

    it('shows as changing while Android moves the call', () => {
      useVoiceStore.setState({ ...live, callOutputs: outputs, callOutputPending: 's' });
      const r = renderRN(<VoiceCall />);
      expect(button(r).props['accessibilityLabel']).toBe('Audio output: changing');
      expect(queryHost(button(r), byTestId('spinner'))).not.toBeNull();
    });

    it('is left off a paused call', () => {
      useVoiceStore.setState({ ...live, callOutputs: outputs, callPaused: 'user' as never });
      const r = renderRN(<VoiceCall />);
      expect(queryHost(r.root, byTestId('call-output'))).toBeNull();
    });
  });

  it('offers Retry on a failed call, with what went wrong', () => {
    useVoiceStore.setState({
      activeSession: session,
      callPhase: 'connecting',
      callConnectedAt: null,
      callError: 'boom',
      callPaused: null,
      callDirect: { status: { failure: 'Line failed' } } as never,
    });
    const r = renderRN(<VoiceCall />);
    expect(hasText(r.root, 'Line failed')).toBe(true);
    expect(queryHost(r.root, byTestId('call-timer'))).toBeNull();
    press(r, 'call-retry');
    expect(panel.retryVoiceCall).toHaveBeenCalled();
    useVoiceStore.setState({ callDirect: null });
  });

  it('offers Resume on a paused call, and says so while reconnecting', () => {
    useVoiceStore.setState({
      activeSession: session,
      callPhase: 'listening',
      callConnectedAt: Date.now(),
      callError: null,
      callPaused: { at: 1 } as never,
      callDirect: null,
    });
    const r = renderRN(<VoiceCall />);
    press(r, 'call-resume');
    expect(panel.resumeVoiceCall).toHaveBeenCalled();
    useVoiceStore.setState({ callPaused: null, callReconnectingSince: Date.now() });
    const again = renderRN(<VoiceCall />);
    expect(queryHost(again.root, byTestId('call-word'))).not.toBeNull();
    useVoiceStore.setState({ callReconnectingSince: null });
  });

  it('shows a failed call as a problem with its reason, Retry and End', () => {
    useVoiceStore.setState({ activeSession: session, callError: 'x', callReconnectingSince: null });
    const r = renderRN(<VoiceCall />);
    expect(queryHost(r.root, byTestId('call-panel'))).not.toBeNull();
    expect(hasText(r.root, 'Call problem')).toBe(true);
    expect(hasText(r.root, 'x')).toBe(true);
    press(r, 'call-retry');
    expect(panel.retryVoiceCall).toHaveBeenCalled();
    press(r, 'call-end');
    expect(panel.endVoiceCall).toHaveBeenCalled();
    useVoiceStore.setState({ callError: null });
  });

  it('keeps a call that ended with a problem on the screen: the reason, Retry places it again, End puts it away', async () => {
    startCall.mockImplementation(() => useVoiceStore.setState({ callPlacing: true }));
    useVoiceStore.setState({
      activeSession: null,
      callPlacing: false,
      callProblem: { chatId: 'a', detail: 'this device has no acoustic echo canceller' },
    });
    const r = renderRN(<VoiceCall />);
    expect(hasText(r.root, 'Call problem')).toBe(true);
    expect(hasText(r.root, 'no acoustic echo canceller')).toBe(true);
    await actAsync(async () => {
      press(r, 'call-retry');
      await flush();
    });
    expect(startCall).toHaveBeenCalledWith('a');
    useVoiceStore.setState({ callPlacing: false });
    press(renderRN(<VoiceCall />), 'call-end');
    expect(useVoiceStore.getState().callProblem).toBeNull();
  });

  it('offers a Call button once a call has ended with no problem, and rings this chat', async () => {
    startCall.mockImplementation(() => useVoiceStore.setState({ callPlacing: true }));
    useVoiceStore.setState({ activeSession: null, callPlacing: false, callProblem: null });
    const r = renderRN(<VoiceCall />);
    expect(queryHost(r.root, byTestId('call-panel'))).toBeNull();
    expect(hasText(r.root, 'Call problem')).toBe(false);
    await actAsync(async () => {
      press(r, 'call-again');
      await flush();
    });
    expect(startCall).toHaveBeenCalledWith('a');
  });

  it('can be hung up while the call is still being placed', () => {
    useVoiceStore.setState({ activeSession: null, callPlacing: true, callProblem: null });
    panel.endVoiceCall.mockClear();
    const r = renderRN(<VoiceCall />);
    expect(hasText(r.root, 'Connecting')).toBe(true);
    press(r, 'call-end');
    expect(panel.endVoiceCall).toHaveBeenCalledTimes(1);
    useVoiceStore.setState({ callPlacing: false });
  });

  it('keeps another chat’s problem off this chat, and offers no Call while a call is being placed or is on another chat', () => {
    useVoiceStore.setState({
      activeSession: null,
      callPlacing: false,
      callProblem: { chatId: 'zzz', detail: 'not here' },
    });
    const r = renderRN(<VoiceCall />);
    expect(hasText(r.root, 'not here')).toBe(false);
    expect(queryHost(r.root, byTestId('call-again'))).not.toBeNull();
    useVoiceStore.setState({ callPlacing: true });
    expect(queryHost(renderRN(<VoiceCall />).root, byTestId('call-again'))).toBeNull();
    useVoiceStore.setState({
      callPlacing: false,
      activeSession: { ...session, chatId: 'b' },
    });
    expect(queryHost(renderRN(<VoiceCall />).root, byTestId('call-again'))).toBeNull();
    useVoiceStore.setState({ activeSession: null, callProblem: null });
  });
});

describe('VoiceCall chrome', () => {
  it('goes back to Chats, keeps the newest words in view, and says when the chat is gone', () => {
    __setLocalSearchParams({ chatId: 'gone' });
    useActiveChatStore.getState().setActiveChat('gone');
    const r = renderRN(<VoiceCall />);
    expect(hasText(r.root, 'Chat not found')).toBe(true);
    findHost(r.root, byTestId('voice-call-back')).props.onPress();
    expect(
      routerMock.replace.mock.calls.length + routerMock.back.mock.calls.length,
    ).toBeGreaterThan(0);
    findHost(r.root, byTestId('voice-call-words')).props.onContentSizeChange();
  });

  it('scrolls to the newest word, and holds a call with nothing said yet', () => {
    const scrollToEnd = vi.fn();
    __setLocalSearchParams({ chatId: 'a' });
    useActiveChatStore.getState().setActiveChat('a');
    useVoiceStore.setState({
      activeSession: { callId: 'fresh', sessionId: '', chatId: 'a', audioUrl: '', startedAt: 1 },
    });
    noteCallStart('fresh', { seq: 0, at: 1 });
    useChatStore.setState({ timelines: {} });
    const r = renderRNWithNodeMock(<VoiceCall />, () => ({ scrollToEnd }));
    findHost(r.root, byTestId('voice-call-words')).props.onContentSizeChange();
    expect(scrollToEnd).toHaveBeenCalledWith({ animated: true });
  });
});

describe('the Manager card', () => {
  it('starts a hands-free call', async () => {
    startVoiceCall.mockImplementation(() => useVoiceStore.setState({ callPlacing: true }));
    const r = renderRN(<VoiceChats />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-manager-hands-free')).props.onPress();
      await flush();
    });
    expect(startVoiceCall).toHaveBeenCalledWith(SPECIAL_THREAD_IDS.manager, 'hands-free');
  });
});

describe('VoiceChats without a Manager', () => {
  it('lists chats alone, and names a Manager that has no name', () => {
    useChatStore.setState({ chats: { a: row('a') } });
    expect(queryHost(renderRN(<VoiceChats />).root, byTestId('voice-manager-card'))).toBeNull();
    useChatStore.setState({
      chats: {
        a: row('a'),
        [SPECIAL_THREAD_IDS.manager]: row(SPECIAL_THREAD_IDS.manager, { name: undefined }),
      },
    });
    const rr = renderRN(<VoiceChats />);
    expect(hasText(rr.root, 'Manager')).toBe(true);
  });
});

describe('VoiceFirstRun', () => {
  it('names the app, the three steps, and scans', async () => {
    const r = renderRN(<VoiceFirstRun />);
    expect(hasText(r.root, 'Patch Voice')).toBe(true);
    for (const step of FIRST_RUN_STEPS) expect(hasText(r.root, step)).toBe(true);
    expect(hasText(r.root, 'Scan a code needs a code made for Patch Voice’s address.')).toBe(true);
    await actAsync(async () => findHost(r.root, byTestId('voice-scan')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith('/pair');
  });
});
