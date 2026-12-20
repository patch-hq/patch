// spec/07 § Session modes — the call bar: the title-bar row of a sustained
// session in both modes. It says what the line is doing with an icon, links to
// the call's chat, and keeps the engines and cost on the card over the timer.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { render as renderIn, screen, act, cleanup, fireEvent } from '@testing-library/react';
import { VoiceBar } from '../components/VoiceBar.js';
import { useVoiceStore, type PauseReason } from '../stores/voiceStore.js';
import { useChatStore, usePreferencesStore } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusedChatId } from '../model/select.js';
import { openRef } from '../lib/open.js';
import { __setAudioOpenerForTests } from '../lib/callDriver.js';
import * as voiceController from '../lib/voiceController.js';
import type { AudioSessionStateName, AudioSessionMode, LiveCallCost } from '@patch/wire/audio';
import { clearCalls, reviseCall, seedCall } from './helpers/calls.js';

const render = renderIn;

function base(mode: AudioSessionMode) {
  return {
    chatId: 'thread_manager',
    startedAt: Date.now(),
    muted: false,
    lastLine: '',
    speaker: 'YOU' as const,
    agentSpeaking: false,
    transcript: '',
    level: 0,
    mode,
    unaddressed: null as string | null,
    followUpUntil: null as number | null,
    phase: 'listening' as AudioSessionStateName,
    reconnecting: false,
    paused: null as PauseReason | null,
    pausedAt: null as number | null,
    pausedMs: 0,
    cost: null as LiveCallCost | null,
    video: null as import('../stores/voiceStore.js').CallVideo | null,
    costWarning: null as import('../stores/voiceStore.js').CostWarning | null,
    direct: null as import('../stores/voiceStore.js').DirectCallBarState | null,
  };
}

function open(mode: AudioSessionMode, over: Partial<ReturnType<typeof base>> = {}): void {
  useVoiceStore.setState({ call: { ...base(mode), ...over } });
}

const icon = (): string => screen.getByTestId('voice-bar-status').getAttribute('aria-label') ?? '';
const meterFlat = (): boolean => screen.getByTestId('voice-bar-line').hasAttribute('data-flat');
const state = (): string | undefined => screen.getByTestId('voice-bar').dataset.state;

describe('call bar', () => {
  beforeEach(() => {
    clearCalls();
    useChatStore.setState({ chats: {} });
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
  });
  afterEach(() => {
    __setAudioOpenerForTests(null);
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is absent with no session', () => {
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar')).toBeNull();
  });

  it('card over the timer names the mode and the cost, plain, and "≈" for an estimate', () => {
    open('call', { cost: { usd: 0.0234, estimate: false } });
    render(<VoiceBar />);
    const detail = screen.getByTestId('voice-bar-detail');
    expect(detail.textContent).toBe('ModeCall' + 'Cost$0.023');
    act(() => useVoiceStore.getState().setCallCost({ usd: 0.12, estimate: true }));
    expect(detail.textContent).toContain('≈ $0.12');
  });

  it('card says "cost unknown" when the host has no price, and has no cost row before one', () => {
    open('hands-free', { cost: { usd: null, estimate: false } });
    const { unmount } = render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-detail').textContent).toBe(
      'ModeHands-freeCostcost unknown',
    );
    unmount();
    open('call');
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-detail').textContent).toBe('ModeCall');
  });

  it('card on a direct call names the engines that hear and speak', () => {
    open('call', {
      direct: {
        engines: { hearing: 'Groq Whisper', voice: 'OpenAI' },
        status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
      },
    });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-detail').textContent).toBe(
      'HearingGroq WhisperVoiceOpenAIModeDirect call',
    );
  });

  it('a failed engine is named beside the timer, and the call stays open', () => {
    open('call', {
      direct: {
        engines: { hearing: 'Groq Whisper', voice: 'OpenAI' },
        status: {
          line: 'listening',
          workingSince: null,
          failure: 'Groq Whisper failed — no key',
          pending: 0,
        },
      },
    });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-failure')).toHaveTextContent(
      'Groq Whisper failed — no key',
    );
    expect(screen.getByTestId('voice-bar-end')).toBeTruthy();
  });

  it('listening, working, speaking and a muted line each say their word, and the meter is live only when someone talks', () => {
    open('call');
    const { rerender } = render(<VoiceBar />);
    expect(state()).toBe('live');
    expect(icon()).toBe('Listening');
    expect(meterFlat()).toBe(false);
    open('call', { phase: 'thinking' });
    rerender(<VoiceBar />);
    expect(icon()).toBe('Thinking…');
    expect(meterFlat()).toBe(true);
    open('call', { phase: 'speaking' });
    rerender(<VoiceBar />);
    expect(icon()).toBe('Speaking');
    expect(meterFlat()).toBe(false);
    open('call', { muted: true });
    rerender(<VoiceBar />);
    expect(icon()).toBe('Muted');
    expect(meterFlat()).toBe(true);
  });

  it('the status slot still says Thinking… on the call’s own chat, which already shows the agent working', () => {
    open('call', { phase: 'thinking' });
    act(() => openRef({ kind: 'chat', chatId: 'thread_manager' }));
    render(<VoiceBar />);
    expect(icon()).toBe('Thinking…');
    expect(screen.getByTestId('voice-bar-status')).toHaveTextContent('Thinking…');
  });

  it('keeps one slot per fact, in order: mode, status, timer, cost, chat, meter, controls', () => {
    open('call', { cost: { usd: 0.0031, estimate: false } });
    render(<VoiceBar />);
    const ids = Array.from(screen.getByTestId('voice-bar').children).map(
      (el) => el.getAttribute('data-testid') ?? el.className,
    );
    expect(ids).toEqual([
      'voice-bar-head',
      'voice-bar-status',
      'voice-bar-timer',
      'voice-bar-cost',
      'voice-bar-chat',
      'voice-bar-line',
      'cb-acts',
    ]);
    expect(screen.getByTestId('voice-bar-head')).toHaveTextContent('On call');
    expect(screen.getByTestId('voice-bar-cost')).toHaveTextContent('$0.0031');
  });

  it('the cost slot is empty until the host sends a price, and says — when it has none', () => {
    open('call');
    const { rerender } = render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-cost')).toBeEmptyDOMElement();
    open('call', { cost: { usd: null, estimate: false } });
    rerender(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-cost')).toHaveTextContent('—');
  });

  it('every control is an 18px glyph in a 32px button', () => {
    open('call');
    render(<VoiceBar />);
    const buttons = screen.getByTestId('voice-bar').querySelectorAll('.cb-acts .cb-btn');
    expect(buttons.length).toBeGreaterThanOrEqual(4);
    for (const b of buttons) {
      expect(b.querySelector('svg')?.getAttribute('width')).toBe('18');
    }
  });

  it('a direct call shows what its own line is doing', () => {
    const status = (line: 'sending' | 'speaking') => ({
      line,
      workingSince: null,
      failure: null,
      pending: 0,
    });
    open('call', { direct: { engines: { hearing: 'a', voice: 'b' }, status: status('sending') } });
    const { rerender } = render(<VoiceBar />);
    expect(icon()).toBe('Thinking…');
    open('call', { direct: { engines: { hearing: 'a', voice: 'b' }, status: status('speaking') } });
    rerender(<VoiceBar />);
    expect(icon()).toBe('Speaking');
  });

  it('names the call’s chat as a link to it, and as plain text when already there', () => {
    useChatStore.setState({
      chats: { thread_manager: { chatId: 'thread_manager', name: 'Boiler diagnosis' } as never },
    });
    open('call');
    render(<VoiceBar />);
    const link = screen.getByTestId('voice-bar-chat');
    expect(link.tagName).toBe('BUTTON');
    expect(link).toHaveTextContent('Manager');
    fireEvent.click(link);
    expect(focusedChatId(useLayoutStore.getState())).toBe('thread_manager');
    act(() => openRef({ kind: 'chat', chatId: 'thread_manager' }));
    expect(screen.getByTestId('voice-bar-chat').tagName).toBe('SPAN');
  });

  it('is not on the call’s chat from another chat or a page that has none', () => {
    open('call');
    act(() => openRef({ kind: 'chat', chatId: 'other' }));
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-chat').tagName).toBe('BUTTON');
    act(() => useLayoutStore.setState(useLayoutStore.getInitialState(), true));
    expect(screen.getByTestId('voice-bar-chat').tagName).toBe('BUTTON');
  });

  it('a dropped line is amber with its short word, and offers only End', () => {
    open('call', { phase: 'speaking', reconnecting: true, agentSpeaking: true });
    render(<VoiceBar />);
    expect(state()).toBe('reconnecting');
    expect(icon()).toBe('Reconnecting…');
    expect(screen.getByTestId('voice-bar-status')).toHaveTextContent('Reconnecting…');
    expect(meterFlat()).toBe(true);
    expect(screen.queryByTestId('voice-bar-mute')).toBeNull();
    expect(screen.queryByTestId('voice-bar-pause')).toBeNull();
    expect(screen.getByTestId('voice-bar-end')).toBeTruthy();
  });

  it('mute, pause and end reach the live session; mute lights while muted', () => {
    const mute = vi.spyOn(voiceController, 'toggleCallMute').mockImplementation(() => {});
    const pause = vi.spyOn(voiceController, 'pauseVoiceCall').mockImplementation(() => {});
    const end = vi.spyOn(voiceController, 'endVoiceCall').mockImplementation(() => {});
    open('hands-free');
    render(<VoiceBar />);
    fireEvent.click(screen.getByTestId('voice-bar-mute'));
    fireEvent.click(screen.getByTestId('voice-bar-pause'));
    fireEvent.click(screen.getByTestId('voice-bar-end'));
    expect(mute).toHaveBeenCalled();
    expect(pause).toHaveBeenCalled();
    expect(end).toHaveBeenCalled();
    expect(screen.queryByTestId('voice-bar-mode')).toBeNull();
    act(() => useVoiceStore.setState({ call: { ...base('hands-free'), muted: true } }));
    expect(screen.getByTestId('voice-bar-mute').getAttribute('aria-label')).toBe('Unmute');
    expect(screen.getByTestId('voice-bar-mute').classList.contains('on')).toBe(true);
  });

  it('a paused call is grey with Resume and End only', () => {
    const resume = vi
      .spyOn(voiceController, 'resumeVoiceCall')
      .mockImplementation(() => Promise.resolve());
    open('call', { paused: 'button' });
    render(<VoiceBar />);
    expect(state()).toBe('paused');
    expect(icon()).toBe('Paused');
    expect(screen.queryByTestId('voice-bar-mute')).toBeNull();
    expect(screen.queryByTestId('voice-bar-pause')).toBeNull();
    expect(screen.getByTestId('voice-bar-end')).toBeTruthy();
    fireEvent.click(screen.getByTestId('voice-bar-resume'));
    expect(resume).toHaveBeenCalled();
  });

  it('runs an m:ss timer off the session start', () => {
    vi.useFakeTimers();
    open('call', { startedAt: Date.now() });
    const { rerender } = render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-timer').textContent).toContain('0:00');
    act(() => {
      vi.advanceTimersByTime(62_000);
    });
    rerender(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-timer').textContent).toContain('1:02');
  });

  it('the timer stops while the call is paused and carries on from where it was after Resume', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    // A host that answers at once and keeps the line alive, so nothing times out as the clock runs.
    __setAudioOpenerForTests(async (opts) => {
      let n = 0;
      const beat = setInterval(
        () => opts.callbacks.onHeartbeat?.({ type: 'audio.heartbeat', sessionId: 's', n: n++ }),
        1_000,
      );
      void Promise.resolve().then(() => opts.callbacks.onState?.('listening', 's'));
      return {
        sessionId: 's',
        chatId: opts.chatId,
        setMuted: () => {},
        finishDictation: () => {},
        isMuted: () => false,
        send: () => true,
        setSessionMode: () => {},
        speak: () => {},
        sendPcm: () => {},
        end: () => clearInterval(beat),
      };
    });
    const record = seedCall('c1', { startedAt: Date.now() });
    await act(async () => {});
    render(<VoiceBar />);
    const timer = (): string =>
      (screen.getByTestId('voice-bar-timer').textContent ?? '').slice(0, 4);
    act(() => void vi.advanceTimersByTime(65_000));
    expect(timer()).toBe('1:05');
    const paused = reviseCall(record, { state: 'paused', pauseReason: 'quiet' });
    act(() => void vi.advanceTimersByTime(190_000));
    expect(timer()).toBe('1:05');
    expect(icon()).toBe('Paused');
    act(() => void reviseCall(paused, { state: 'connecting', pauseReason: undefined }));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(timer()).toBe('1:15');
  });
});

describe('voice bar — video and spend warnings', () => {
  beforeEach(() => {
    clearCalls();
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
  });
  afterEach(() => cleanup());

  it('offers the camera, off, on a call', () => {
    open('call');
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-camera').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('voice-bar-video')).toBeNull();
  });

  it('a camera that is on says so, with a preview', () => {
    open('call', {
      video: { source: 'camera', facing: 'user', stream: {} as MediaStream },
    });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-video-chip').textContent).toBe('Camera on');
    expect(screen.getByTestId('voice-bar-preview')).toBeTruthy();
  });

  it('the preview floats as a small window, snaps to a corner on drag and resizes on a click', () => {
    open('call', { video: { source: 'camera', facing: 'user', stream: {} as MediaStream } });
    render(<VoiceBar />);
    const win = screen.getByTestId('voice-bar-video');
    expect(win.parentElement).toBe(document.body);
    expect(win.getAttribute('data-corner')).toBe('bottom-right');
    expect(parseInt(win.style.width, 10)).toBeLessThanOrEqual(180);
    fireEvent.pointerDown(win, { clientX: 900, clientY: 600, pointerId: 1 });
    fireEvent.pointerUp(win, { clientX: 20, clientY: 20, pointerId: 1 });
    expect(win.getAttribute('data-corner')).toBe('top-left');
    fireEvent.pointerDown(win, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(win, { clientX: 20, clientY: 20, pointerId: 1 });
    expect(win.getAttribute('data-size')).toBe('large');
  });

  it('a camera can be switched from the preview and from the call bar; a share cannot', () => {
    open('call', { video: { source: 'camera', facing: 'user', stream: {} as MediaStream } });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-preview-flip')).toBeTruthy();
    expect(screen.getByTestId('voice-bar-flip')).toBeTruthy();
    cleanup();
    open('call', { video: { source: 'screen', facing: 'user', stream: {} as MediaStream } });
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar-preview-flip')).toBeNull();
    expect(screen.queryByTestId('voice-bar-flip')).toBeNull();
  });

  it('a share says Sharing', () => {
    open('call', { video: { source: 'screen', facing: 'user', stream: {} as MediaStream } });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-video-chip').textContent).toBe('Sharing');
  });

  it('a voice agent that takes no video says why when the camera is pressed', () => {
    const agent = structuredClone(DEFAULT_SHARED_SETTINGS.voiceAgent);
    agent.provider = 'elevenlabs';
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, voiceAgent: agent },
    });
    open('call');
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-camera').getAttribute('title')).toMatch(/speech only/);
  });

  it('shows the spend warning and, once given, when the call ends by itself', () => {
    open('call', { costWarning: { usd: 1.02, passedUsd: 1 } });
    const { rerender } = render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-cost-warning').textContent).toBe(
      'This call has passed $1.00.',
    );
    open('call', { costWarning: { usd: 1.9, passedUsd: 1, endsAtUsd: 2 } });
    rerender(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-cost-warning').textContent).toBe(
      'This call has passed $1.00. The call ends by itself at $2.00.',
    );
  });

  it('shows no warning before the host raises one', () => {
    open('call');
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar-cost-warning')).toBeNull();
  });
});
