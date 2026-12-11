// Call strip (spec/15 § Voice states — Voice call): one strip pinned at the top
// of every screen while a call runs — On call · length · waveform · mute · end.
// Tapping it returns to the call's chat. No Call/Hands-free switch (it lives in
// the call button's menu). Connecting is neutral; a failure shows its reason
// and Retry.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  actSync,
  byLabel,
  byTestId,
  findHost,
  queryHost,
  renderRN as renderRNRaw,
  textOf,
} from './testUtils/render';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useMicLevelStore } from '../src/stores/micLevelStore';
import { routerMock, __resetRouterMock } from './stubs/expo-router';

const { endVoiceCallSpy, retrySpy, setCallMutedSpy, pauseSpy, resumeSpy, speakerSpy } = vi.hoisted(
  () => ({
    endVoiceCallSpy: vi.fn().mockResolvedValue(undefined),
    retrySpy: vi.fn().mockResolvedValue(undefined),
    setCallMutedSpy: vi.fn(),
    pauseSpy: vi.fn(),
    resumeSpy: vi.fn(),
    speakerSpy: vi.fn(),
  }),
);
vi.mock('../src/lib/voiceCall', () => ({
  endVoiceCall: endVoiceCallSpy,
  retryVoiceCall: retrySpy,
  setCallMuted: setCallMutedSpy,
  pauseVoiceCall: pauseSpy,
  resumeVoiceCall: resumeSpy,
  toggleCallSpeaker: speakerSpy,
}));

import { CallStrip } from '../src/components/CallStrip';

const T0 = new Date('2026-09-24T10:00:00Z').getTime();
const mounted: ReturnType<typeof renderRNRaw>[] = [];
function renderRN(el: React.ReactElement): ReturnType<typeof renderRNRaw> {
  const r = renderRNRaw(el);
  mounted.push(r);
  return r;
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
  useVoiceStore.setState({ activeSession: null, callError: null, callConnectedAt: null });
});

afterEach(() => {
  for (const r of mounted.splice(0)) actSync(() => r.unmount());
  vi.useRealTimers();
});

describe('CallStrip', () => {
  it('renders nothing with no call', () => {
    expect(renderRN(<CallStrip />).toJSON()).toBeNull();
  });

  it('reads On call with the length after it, and a waveform instead of "Listening"', () => {
    call();
    const r = renderRN(<CallStrip />);
    expect(findHost(r.root, byTestId('call-phase')).props['accessibilityLabel']).toBe('On call');
    expect(textOf(findHost(r.root, byTestId('call-timer')))).toBe('0:00');
    expect(queryHost(r.root, byTestId('call-wave'))).not.toBeNull();
    actSync(() => {
      vi.advanceTimersByTime(83_000);
    });
    expect(textOf(findHost(r.root, byTestId('call-timer')))).toBe('1:23');
  });

  it('shows the running cost after the length, "≈" when it is an estimate, and nothing before one is known', () => {
    call();
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-cost'))).toBeNull();
    actSync(() => useVoiceStore.getState().setCallCost({ usd: 0.0234, estimate: false }));
    expect(textOf(findHost(r.root, byTestId('call-cost')))).toBe('$0.023');
    actSync(() => useVoiceStore.getState().setCallCost({ usd: 0.12, estimate: true }));
    expect(textOf(findHost(r.root, byTestId('call-cost')))).toBe('≈ $0.12');
  });

  it('the waveform follows the mic level and goes flat when muted', () => {
    call();
    const r = renderRN(<CallStrip />);
    actSync(() => {
      useMicLevelStore.setState({ level: 1 });
      vi.advanceTimersByTime(200);
    });
    const heights = (): number[] =>
      (
        findHost(r.root, byTestId('call-wave')).children as unknown as Array<{
          props: { style: { height: number } };
        }>
      ).map((c) => c.props.style.height);
    expect(heights().at(-1)).toBe(22);
    actSync(() => useVoiceStore.setState({ callMuted: true }));
    actSync(() => {
      vi.advanceTimersByTime(200);
    });
    expect(heights().at(-1)).toBe(2);
  });

  it('hands-free is named in the head, and shows the address-word hint on a second line', () => {
    call({ callMode: 'hands-free' });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-phase')))).toBe('Hands-free');
    expect(textOf(findHost(r.root, byTestId('call-hint')))).toBe('Start with “patch”');
  });

  it('hands-free says Hearing you while the host’s VAD hears speech, in place of the waveform', () => {
    call({ callMode: 'hands-free', callPhase: 'transcribing' });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-hearing')))).toBe('Hearing you');
    expect(queryHost(r.root, byTestId('call-wave'))).toBeNull();
  });

  it('keeps its labels to one line so the strip height does not change', () => {
    call({ callPhase: 'thinking', callMode: 'hands-free', callConnectedAt: Date.now() });
    const r = renderRN(<CallStrip />);
    for (const id of ['call-working', 'call-phase', 'call-timer', 'call-hint']) {
      expect(findHost(r.root, byTestId(id)).props.numberOfLines, id).toBeGreaterThan(0);
    }
    expect(findHost(r.root, byTestId('call-working')).props.numberOfLines).toBe(1);
  });

  it('shows the follow-up window with the seconds left, counting down', () => {
    call({ callMode: 'hands-free', callFollowUpUntil: T0 + 24_000 });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-follow-up')))).toBe('24s');
    actSync(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(textOf(findHost(r.root, byTestId('call-follow-up')))).toBe('19s');
    actSync(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(queryHost(r.root, byTestId('call-follow-up'))).toBeNull();
  });

  it('shows no follow-up countdown in a call, or while Patch is speaking', () => {
    call({ callMode: 'call', callFollowUpUntil: T0 + 24_000 });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-follow-up'))).toBeNull();
    actSync(() => useVoiceStore.setState({ callMode: 'hands-free', callPhase: 'speaking' }));
    expect(queryHost(r.root, byTestId('call-follow-up'))).toBeNull();
  });

  it('carries no Call/Hands-free switch', () => {
    call();
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-mode-switch'))).toBeNull();
  });

  it('a hand-off running reads Agent working in place of the waveform', () => {
    call({ callPhase: 'thinking' });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-working')))).toBe('Agent working');
    expect(queryHost(r.root, byTestId('call-wave'))).toBeNull();
  });

  it('connecting is its own state: counting dots, no clock, no waveform', () => {
    call({ callPhase: 'connecting', callConnectedAt: null });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-connecting')))).toBe('Connecting.');
    expect(queryHost(r.root, byTestId('call-timer'))).toBeNull();
    expect(queryHost(r.root, byTestId('call-wave'))).toBeNull();
  });

  it('a dropped line reads Lost contact with the clock held where it dropped', () => {
    call({ callPhase: 'connecting', callReconnectingSince: T0 + 65_000 });
    vi.setSystemTime(T0 + 90_000);
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-connecting')))).toBe('Lost contact');
    expect(textOf(findHost(r.root, byTestId('call-timer')))).toBe('1:05');
    expect(queryHost(r.root, byTestId('call-wave'))).toBeNull();
  });

  it('a failure while reconnecting shows the failure, not Lost contact', () => {
    call({ callPhase: 'connecting', callReconnectingSince: T0, callError: 'host gone' });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-connecting'))).toBeNull();
  });

  it('carries no live words: the call’s words are in the chat, the strip shows the unaddressed line', () => {
    call({ callMode: 'hands-free', callUnaddressed: 'old' });
    const r = renderRN(<CallStrip />);
    expect(queryHost(r.root, byTestId('call-partial'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('call-unaddressed')))).toContain('not addressed');
  });

  it('tapping the strip returns to the call’s chat', () => {
    call();
    const r = renderRN(<CallStrip />);
    findHost(r.root, byTestId('call-strip-open')).props['onPress']();
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/thread_manager');
  });

  it('mute and end are wired', () => {
    call();
    const r = renderRN(<CallStrip />);
    findHost(r.root, byLabel('Mute')).props['onPress']();
    expect(setCallMutedSpy).toHaveBeenCalledWith(true);
    findHost(r.root, byLabel('End call')).props['onPress']();
    expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
  });

  it('a failed call shows the reason and Retry, and End still works', () => {
    call({ callError: 'Call dropped — the audio connection closed' });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-phase')))).toBe('Call problem');
    expect(textOf(findHost(r.root, byTestId('call-error')))).toContain('Call dropped');
    expect(queryHost(r.root, byTestId('call-partial'))).toBeNull();
    findHost(r.root, byLabel('Retry call')).props['onPress']();
    expect(retrySpy).toHaveBeenCalledTimes(1);
    findHost(r.root, byLabel('End call')).props['onPress']();
    expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
  });

  it('pause sits beside end and pauses the call', () => {
    call();
    const r = renderRN(<CallStrip />);
    findHost(r.root, byLabel('Pause call')).props['onPress']();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
  });

  it('the timer stops while the call is paused and carries on from where it was after Resume', () => {
    call();
    const r = renderRN(<CallStrip />);
    const timer = (): string => textOf(findHost(r.root, byTestId('call-timer')));
    actSync(() => {
      vi.advanceTimersByTime(65_000);
    });
    expect(timer()).toBe('1:05');
    actSync(() => useVoiceStore.getState().setCallPaused('quiet'));
    actSync(() => {
      vi.advanceTimersByTime(190_000);
    });
    expect(timer()).toBe('1:05');
    actSync(() => useVoiceStore.getState().setCallPaused(null));
    actSync(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(timer()).toBe('1:15');
  });

  it('a call held for another call reads On hold', () => {
    call({ callPaused: 'held' });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-paused')))).toBe('On hold');
  });

  it('a paused call reads Paused with Resume and End, and nothing else', () => {
    call({ callPaused: 'headphones' });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-paused')))).toBe('Paused');
    expect(queryHost(r.root, byTestId('call-wave'))).toBeNull();
    expect(queryHost(r.root, byTestId('call-mute'))).toBeNull();
    expect(queryHost(r.root, byTestId('call-pause'))).toBeNull();
    expect(queryHost(r.root, byTestId('call-partial'))).toBeNull();
    findHost(r.root, byLabel('Resume call')).props['onPress']();
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    findHost(r.root, byLabel('End call')).props['onPress']();
    expect(endVoiceCallSpy).toHaveBeenCalledTimes(1);
  });
});

describe('a direct call on the strip', () => {
  const status = { line: 'listening' as const, workingSince: null, failure: null, pending: 0 };
  it('says direct, shows the setup, and counts the agent working', () => {
    call({ callDirect: { setup: 'Android · ElevenLabs voice', status } });
    const r = renderRN(<CallStrip />);
    expect(findHost(r.root, byTestId('call-phase')).props['accessibilityLabel']).toBe(
      'On call · direct',
    );
    expect(textOf(findHost(r.root, byTestId('call-direct-setup')))).toBe(
      'Android · ElevenLabs voice',
    );
    actSync(() =>
      useVoiceStore
        .getState()
        .setDirectStatus({ ...status, line: 'working', workingSince: T0 - 42_000 }),
    );
    expect(textOf(findHost(r.root, byTestId('call-direct-status')))).toBe('Agent working · 0:42');
  });

  it('names a failed engine, and the call stays up with its controls', () => {
    call({
      callDirect: {
        setup: 'Android · OpenAI voice',
        status: { ...status, failure: 'OpenAI failed — HTTP 429' },
      },
    });
    const r = renderRN(<CallStrip />);
    expect(textOf(findHost(r.root, byTestId('call-direct-failure')))).toBe(
      'OpenAI failed — HTTP 429',
    );
    expect(queryHost(r.root, byTestId('call-mute'))).not.toBeNull();
  });
});

describe('call strip — video and spend warnings', () => {
  it('words the spend warning, and when the call ends by itself', async () => {
    const { costWarningText } = await import('../src/components/CallStrip');
    expect(costWarningText({ usd: 1.02, passedUsd: 1 })).toBe('This call has passed $1.00.');
    expect(costWarningText({ usd: 1.9, passedUsd: 1, endsAtUsd: 2 })).toBe(
      'This call has passed $1.00. The call ends by itself at $2.00.',
    );
    expect(costWarningText({ usd: 1.9, endsAtUsd: 2 })).toBe(
      'This call has cost $1.90. The call ends by itself at $2.00.',
    );
  });

  describe('speakerphone button', () => {
    it('shows off on the earpiece and lit on the speaker, from the route Android reports, and toggles', () => {
      call({ callRoute: 'earpiece' });
      const r = renderRN(<CallStrip />);
      const off = findHost(r.root, byTestId('call-speaker'));
      expect(off.props['accessibilityState']).toEqual({ selected: false });
      off.props['onPress']();
      expect(speakerSpy).toHaveBeenCalledTimes(1);
      actSync(() => useVoiceStore.getState().setCallRoute('speaker'));
      expect(findHost(r.root, byTestId('call-speaker')).props['accessibilityState']).toEqual({
        selected: true,
      });
    });

    it('is not offered while a headset is the route, or before Android has said', () => {
      call({ callRoute: 'headset' });
      const r = renderRN(<CallStrip />);
      expect(queryHost(r.root, byTestId('call-speaker'))).toBeNull();
      actSync(() => useVoiceStore.getState().setCallRoute(null));
      expect(queryHost(r.root, byTestId('call-speaker'))).toBeNull();
    });
  });
});
