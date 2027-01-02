// Call strip (spec/15 § Voice states — Voice call): one strip pinned at the top
// of every screen while a call runs — status icon · chat title · length ·
// controls. The icon and tint come from the call's record and the line; the
// title returns to the call's chat; the timer opens the engines and cost.

import React from 'react';
import { pausedClock } from '@patch/wire/audio';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  actSync,
  byLabel,
  byTestId,
  findHost,
  hasText,
  queryHost,
  renderRN as renderRNRaw,
  textOf,
} from './testUtils/render';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useMicLevelStore } from '../src/stores/micLevelStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { useChatStore } from '@patch/client';

const {
  endVoiceCallSpy,
  retrySpy,
  setCallMutedSpy,
  setCallModeSpy,
  pauseSpy,
  resumeSpy,
  selectOutputSpy,
} = vi.hoisted(() => ({
  setCallModeSpy: vi.fn(),
  endVoiceCallSpy: vi.fn().mockResolvedValue(undefined),
  retrySpy: vi.fn().mockResolvedValue(undefined),
  setCallMutedSpy: vi.fn(),
  pauseSpy: vi.fn(),
  resumeSpy: vi.fn(),
  selectOutputSpy: vi.fn(),
}));
vi.mock('../src/lib/voiceCall', () => ({
  endVoiceCall: endVoiceCallSpy,
  retryVoiceCall: retrySpy,
  setCallMuted: setCallMutedSpy,
  setCallMode: setCallModeSpy,
  pauseVoiceCall: pauseSpy,
  resumeVoiceCall: resumeSpy,
  selectCallOutput: selectOutputSpy,
}));

const route = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('../src/lib/currentRoute', () => ({
  useCurrentRoute: () => ({ ready: true, pathname: route.pathname, id: undefined }),
}));

import { CallStrip } from '../src/components/CallStrip';
import { putSettings, currentSettings } from './testUtils/settingsFixtures';

const T0 = new Date('2026-09-24T10:00:00Z').getTime();
const mounted: ReturnType<typeof renderRNRaw>[] = [];
function renderRN(el: React.ReactElement): ReturnType<typeof renderRNRaw> {
  const r = renderRNRaw(el);
  mounted.push(r);
  return r;
}

function setPaused(p: 'quiet' | null): void {
  useVoiceStore.setState((st) => {
    const clock = pausedClock(
      { pausedAt: st.callPausedAt, pausedMs: st.callPausedMs },
      p !== null,
      Date.now(),
    );
    return { callPaused: p, callPausedAt: clock.pausedAt, callPausedMs: clock.pausedMs };
  });
}

function call(extra: Partial<ReturnType<typeof useVoiceStore.getState>> = {}): void {
  useVoiceStore.setState({
    activeSession: { sessionId: 'sess-1', chatId: 'thread_manager', audioUrl: '/a', startedAt: T0 },
    callMuted: false,
    callError: null,
    callPhase: 'listening',
    callMode: 'call',
    callUnaddressed: null,
    callFollowUpUntil: null,
    callConnectedAt: T0,
    callReconnectingSince: null,
    callAddressWord: 'patch',
    callPaused: null,
    callPausedAt: null,
    callPausedMs: 0,
    callDirect: null,
    callCost: null,
    ...extra,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  __resetRouterMock();
  useMicLevelStore.getState().reset();
  route.pathname = '/';
  useChatStore.setState({ chats: {} });
  useVoiceStore.setState({
    activeSession: null,
    callPlacing: null,
    callError: null,
    callConnectedAt: null,
  });
});

afterEach(() => {
  for (const r of mounted.splice(0)) actSync(() => r.unmount());
  vi.useRealTimers();
});

const state = (r: ReturnType<typeof renderRNRaw>): unknown =>
  findHost(r.root, byTestId('call-strip')).props['accessibilityLabel'];
const iconLabel = (r: ReturnType<typeof renderRNRaw>): boolean =>
  queryHost(r.root, byLabel('Agent working')) !== null;
const press = (r: ReturnType<typeof renderRNRaw>, label: string): void =>
  findHost(r.root, byLabel(label)).props['onPress']();

describe('CallStrip', () => {
  it('says Switched to <chat> after the call moves, until the new chat is ready', () => {
    useChatStore.setState({
      chats: { c2: { chatId: 'c2', name: 'Garden', folder: '/x' } as never },
    });
    call({ callSwitchedTo: { chatId: 'c2', at: T0 } });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-word')))).toBe('Switched to Garden');
    actSync(() => useVoiceStore.getState().clearCallSwitchedTo());
    expect(queryHost(r.root, byTestId('call-word'))).toBeNull();
  });

  it('renders nothing with no call', () => {
    expect(renderRN(<CallStrip />).toJSON()).toBeNull();
  });

  it('keeps the chat title to one line', () => {
    call();
    const r = renderRN(<CallStrip />);
    const title = findHost(r.root, byTestId('call-title'));
    const single = (i: { props: Record<string, unknown> }) => i.props['numberOfLines'] === 1;
    expect(single(title) || title.findAll(single).length > 0).toBe(true);
  });

  it('listening shows the waveform icon, the chat name and a timer that counts', () => {
    useChatStore.setState({
      chats: { thread_manager: { chatId: 'thread_manager', name: null, folder: '/x' } as never },
    });
    call();
    const r = renderRN(<CallStrip />);
    expect(state(r)).toBe('live');
    expect(queryHost(r.root, byLabel('Listening'))).not.toBeNull();
    expect(textOf(findHost(r.root, byTestId('call-title')))).toBe('Manager');
    expect(textOf(findHost(r.root, byTestId('call-timer')))).toBe('0:00');
    actSync(() => {
      vi.advanceTimersByTime(83_000);
    });
    expect(textOf(findHost(r.root, byTestId('call-timer')))).toBe('1:23');
  });

  it('the agent working shows the bot, except on the call’s own chat, which shows it itself', () => {
    call({ callPhase: 'thinking' });
    const r = renderRN(<CallStrip />);
    expect(iconLabel(r)).toBe(true);
    route.pathname = '/chats/thread_manager';
    actSync(() => useVoiceStore.setState({ callMuted: false }));
    actSync(() => r.update(<CallStrip />));
    expect(iconLabel(r)).toBe(false);
  });

  it('speaking shows its own icon', () => {
    call({ callPhase: 'speaking' });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byLabel('Speaking'))).not.toBeNull();
  });

  it('the title returns to the call’s chat, and is plain text when already there', () => {
    call();
    const r = renderRN(<CallStrip />);
    findHost(r.root, byTestId('call-title')).props['onPress']();
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/thread_manager');
    route.pathname = '/chats/thread_manager';
    actSync(() => r.update(<CallStrip />));
    expect(queryHost(r.root, byTestId('call-title'))).toBeNull();
  });

  it('not on the call’s chat from a screen that is not a chat, or another chat', () => {
    call();
    route.pathname = '/settings';
    const r = renderRN(<CallStrip />);
    expect(findHost(r.root, byTestId('call-title')).props['onPress']).toBeDefined();
    route.pathname = '/chats/other';
    actSync(() => r.update(<CallStrip />));
    expect(findHost(r.root, byTestId('call-title')).props['onPress']).toBeDefined();
  });

  it('the timer opens the card with the mode and cost, and closes it again', () => {
    call({ callCost: { usd: 0.0234, estimate: false } });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-details'))).toBeNull();
    findHost(r.root, byTestId('call-timer')).props['onPress']();
    expect(textOf(findHost(r.root, byTestId('call-details')))).toBe('ModeCallCost$0.023');
    findHost(r.root, byTestId('call-timer')).props['onPress']();
    expect(queryHost(r.root, byTestId('call-details'))).toBeNull();
  });

  it('a direct call’s card names the engines that hear and speak', () => {
    call({
      callDirect: {
        engines: { hearing: 'Groq Whisper', voice: 'ElevenLabs' },
        status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
      },
    });
    const r = renderRN(<CallStrip />);
    findHost(r.root, byTestId('call-timer')).props['onPress']();
    expect(textOf(findHost(r.root, byTestId('call-details')))).toBe(
      'HearingGroq WhisperVoiceElevenLabsModeDirect call',
    );
  });

  it('a direct call shows what its own line is doing, and names a failed engine', () => {
    const status = { line: 'sending' as const, workingSince: null, failure: null, pending: 0 };
    call({ callDirect: { engines: { hearing: 'a', voice: 'b' }, status } });
    const r = renderRN(<CallStrip />);
    expect(iconLabel(r)).toBe(true);
    actSync(() =>
      useVoiceStore.getState().setDirectStatus({ ...status, failure: 'OpenAI failed — HTTP 429' }),
    );
    expect(textOf(findHost(r.root, byTestId('call-note')))).toBe('OpenAI failed — HTTP 429');
    expect(queryHost(r.root, byTestId('call-mute'))).not.toBeNull();
  });

  it('muting lights the mute button and flattens the icon', () => {
    call({ callMuted: true });
    const r = renderRN(<CallStrip />);
    expect(findHost(r.root, byTestId('call-mute')).props['accessibilityState']).toEqual({
      selected: true,
    });
    press(r, 'Unmute');
    expect(setCallMutedSpy).toHaveBeenCalledWith(false);
  });

  it('mute, pause and end are wired', () => {
    call();
    const r = renderRN(<CallStrip />);
    press(r, 'Mute');
    expect(setCallMutedSpy).toHaveBeenCalledWith(true);
    press(r, 'Pause call');
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    press(r, 'End call');
    expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
  });

  it('a dropped line is amber, says Reconnecting…, holds the clock and offers only End', () => {
    call({ callPhase: 'connecting', callReconnectingSince: T0 + 65_000 });
    vi.setSystemTime(T0 + 90_000);
    const r = renderRN(<CallStrip />);
    expect(state(r)).toBe('reconnecting');
    expect(textOf(findHost(r.root, byTestId('call-word')))).toBe('Reconnecting…');
    expect(textOf(findHost(r.root, byTestId('call-timer')))).toBe('1:05');
    expect(queryHost(r.root, byTestId('call-mute'))).toBeNull();
    expect(queryHost(r.root, byTestId('call-end'))).not.toBeNull();
  });

  it('a failed call is red, says Connection lost once, and offers Retry and End', () => {
    call({
      callPhase: 'connecting',
      callReconnectingSince: T0,
      callError: 'Call dropped — the audio connection closed',
    });
    const r = renderRN(<CallStrip />);
    expect(state(r)).toBe('lost');
    expect(textOf(findHost(r.root, byTestId('call-word')))).toBe('Connection lost');
    expect(queryHost(r.root, byTestId('call-note'))).toBeNull();
    press(r, 'Retry call');
    expect(retrySpy).toHaveBeenCalledTimes(1);
    press(r, 'End call');
    expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
  });

  describe.each([
    [
      'before the host has answered',
      () => {
        call({ callPhase: 'connecting', callConnectedAt: null });
        useVoiceStore.setState({ activeSession: null, callPlacing: 'c1' });
      },
    ],
    [
      'once the host has a record of it',
      () =>
        call({
          activeSession: {
            callId: 'k1',
            sessionId: '',
            chatId: 'c1',
            audioUrl: '',
            startedAt: T0,
          },
          callPhase: 'connecting',
          callConnectedAt: null,
        }),
    ],
  ])('connecting, %s', (_when, place) => {
    beforeEach(() => {
      useChatStore.setState({
        chats: { c1: { chatId: 'c1', name: 'Trip', folder: '/x' } as never },
      });
      place();
    });

    it('shows the ring, the chat to go to and End, and nothing else', () => {
      const r = renderRN(<CallStrip />);
      expect(queryHost(r.root, byLabel('Connecting'))).not.toBeNull();
      expect(textOf(findHost(r.root, byTestId('call-strip')))).toBe('Trip');
      for (const id of ['call-mute', 'call-pause', 'call-output', 'call-timer', 'call-word'])
        expect(queryHost(r.root, byTestId(id))).toBeNull();
      press(r, 'End call');
      expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
    });

    it('does not repeat the name on the call’s own chat', () => {
      route.pathname = '/chats/c1';
      const r = renderRN(<CallStrip />);
      expect(textOf(findHost(r.root, byTestId('call-strip')))).toBe('');
      expect(queryHost(r.root, byTestId('call-end'))).not.toBeNull();
    });
  });

  it('connecting has no timer yet', () => {
    call({ callPhase: 'connecting', callConnectedAt: null });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-timer'))).toBeNull();
  });

  it('a paused call is grey with Resume and End only, whatever paused it', () => {
    call({ callPaused: 'headphones' });
    const r = renderRN(<CallStrip />);
    expect(state(r)).toBe('paused');
    expect(queryHost(r.root, byLabel('Paused'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('call-mute'))).toBeNull();
    expect(queryHost(r.root, byTestId('call-pause'))).toBeNull();
    press(r, 'Resume call');
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    press(r, 'End call');
    expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
  });

  it('the timer stops while the call is paused and carries on from where it was after Resume', () => {
    call();
    const r = renderRN(<CallStrip />);
    const timer = (): string => textOf(findHost(r.root, byTestId('call-timer')));
    actSync(() => {
      vi.advanceTimersByTime(65_000);
    });
    expect(timer()).toBe('1:05');
    actSync(() => setPaused('quiet'));
    actSync(() => {
      vi.advanceTimersByTime(190_000);
    });
    expect(timer()).toBe('1:05');
    actSync(() => setPaused(null));
    actSync(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(timer()).toBe('1:15');
  });

  it('words the spend warning on the strip when the host raises one', () => {
    call({ callCostWarning: { usd: 1.9, passedUsd: 1, endsAtUsd: 2 } });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-cost-warning')))).toBe(
      'This call has passed $1.00. The call ends by itself at $2.00.',
    );
  });

  describe('output picker', () => {
    const outputs = {
      outputs: [
        { id: 'e', name: 'Earpiece', kind: 'earpiece' as const },
        { id: 's', name: 'Speaker', kind: 'speaker' as const },
        { id: 'b', name: 'Pixel Buds Pro 2', kind: 'bluetooth' as const },
      ],
      current: 'e',
    };
    const open = (r: ReturnType<typeof renderRN>) =>
      actSync(() => findHost(r.root, byTestId('call-output')).props['onPress']());

    it('is hidden until Android has reported where the call is', () => {
      call({ callOutputs: null });
      const r = renderRN(<CallStrip />);
      expect(queryHost(r.root, byTestId('call-output'))).toBeNull();
    });

    it('shows the current output on its button, from what Android reports', () => {
      call({ callOutputs: outputs });
      const r = renderRN(<CallStrip />);
      expect(findHost(r.root, byTestId('call-output')).props['accessibilityLabel']).toBe(
        'Audio output: Phone',
      );
      actSync(() => useVoiceStore.getState().setCallOutputs({ ...outputs, current: 'b' }));
      expect(findHost(r.root, byTestId('call-output')).props['accessibilityLabel']).toBe(
        'Audio output: Pixel Buds Pro 2',
      );
    });

    it('lists every output under the button, ticks the current one, and moves the call on a pick', () => {
      call({ callOutputs: outputs });
      const r = renderRN(<CallStrip />);
      expect(queryHost(r.root, byTestId('anchored-menu-card'))).toBeNull();
      open(r);
      const card = findHost(r.root, byTestId('anchored-menu-card'));
      // Fixed test window rect for the button: x 16, y 300, 200 x 40.
      expect(card.parent!.parent!.props['style'].top).toBe(300 + 40 + 8);
      for (const label of ['Phone', 'Speaker', 'Pixel Buds Pro 2'])
        expect(hasText(card, label)).toBe(true);
      const row = (id: string) => findHost(r.root, byTestId(`call-output-option-${id}`));
      expect(row('e').props['accessibilityState']).toEqual({ disabled: false, selected: true });
      expect(row('s').props['accessibilityState']).toEqual({ disabled: false, selected: false });
      actSync(() => row('b').props['onPress']());
      expect(selectOutputSpy).toHaveBeenCalledWith('b');
      expect(queryHost(r.root, byTestId('anchored-menu-card'))).toBeNull();
    });

    it('shows the button as changing until Android reports the output, never the one asked for', () => {
      call({ callOutputs: outputs, callOutputPending: 'b' });
      const r = renderRN(<CallStrip />);
      const button = () => findHost(r.root, byTestId('call-output'));
      expect(button().props['accessibilityLabel']).toBe('Audio output: changing');
      expect(queryHost(button(), byTestId('spinner'))).not.toBeNull();
      actSync(() => useVoiceStore.getState().setCallOutputs({ ...outputs, current: 's' }));
      expect(button().props['accessibilityLabel']).toBe('Audio output: Speaker');
    });

    it('keeps the tick where Android has it when a change is not made', () => {
      call({ callOutputs: outputs });
      const r = renderRN(<CallStrip />);
      open(r);
      actSync(() => findHost(r.root, byTestId('call-output-option-s')).props['onPress']());
      // selectCallOutput is mocked: Android reported nothing, so the call is still on the phone.
      open(r);
      expect(
        findHost(r.root, byTestId('call-output-option-e')).props['accessibilityState'],
      ).toEqual({ disabled: false, selected: true });
    });

    it('lists any number of outputs', () => {
      const many = {
        outputs: Array.from({ length: 200 }, (_, i) => ({
          id: `h${i}`,
          name: `Headset ${i}`,
          kind: 'bluetooth' as const,
        })),
        current: 'h0',
      };
      call({ callOutputs: many });
      const r = renderRN(<CallStrip />);
      open(r);
      expect(findHost(r.root, byTestId('call-output-option-h199'))).toBeDefined();
    });
  });

  it('the camera shows only where a camera applies: a direct call has none until one is on', () => {
    call({
      callDirect: {
        engines: { hearing: 'a', voice: 'b' },
        status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
      },
    });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-camera-toggle'))).toBeNull();
    actSync(() => useVoiceStore.getState().setCallVideo({ facing: 'front' }));
    expect(queryHost(r.root, byTestId('call-camera-toggle'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('call-camera-flip'))).not.toBeNull();
  });

  describe('hands-free button', () => {
    afterEach(() => putSettings(null));
    const experimental = (on: boolean): void =>
      putSettings({ ...currentSettings(), preferences: { experimentalCalls: on } });

    it('is offered only with the experimental Voice calls switch on', () => {
      call();
      experimental(false);
      const r = renderRN(<CallStrip />);
      expect(queryHost(r.root, byTestId('call-hands-free'))).toBeNull();
      actSync(() => experimental(true));
      expect(queryHost(r.root, byTestId('call-hands-free'))).not.toBeNull();
    });

    it('flips the open call between call and hands-free, lit while hands-free', () => {
      experimental(true);
      call();
      const r = renderRN(<CallStrip />);
      const button = () => findHost(r.root, byTestId('call-hands-free'));
      expect(button().props.accessibilityState).toMatchObject({ selected: false });
      actSync(() => button().props.onPress());
      expect(setCallModeSpy).toHaveBeenLastCalledWith('hands-free');
      actSync(() => useVoiceStore.setState({ callMode: 'hands-free' }));
      expect(button().props.accessibilityState).toMatchObject({ selected: true });
      actSync(() => button().props.onPress());
      expect(setCallModeSpy).toHaveBeenLastCalledWith('call');
    });
  });
});
