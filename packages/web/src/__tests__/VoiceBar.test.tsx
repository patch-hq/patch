// spec/07 § Session modes — the voice bar, which is the whole surface of a
// sustained session in both modes (there is no floating call capsule).
//
// The bug it was built for: a hands-free session dropped every unaddressed
// utterance at the host and the surface said nothing about it, so an open,
// working line looked like a broken call. The bar must always state what the
// line is doing, and in hands-free must name the word that wakes it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
import { VoiceBar, describeLine, HEARD_LINGER_MS } from '../components/VoiceBar.js';
import { useVoiceStore, type PauseReason } from '../stores/voiceStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import * as voiceController from '../lib/voiceController.js';
import type { AudioSessionStateName, AudioSessionMode, LiveCallCost } from '@patch/wire/audio';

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

const line = (): string => screen.getByTestId('voice-bar-line').textContent ?? '';
const note = (): string | null => screen.queryByTestId('voice-bar-note')?.textContent ?? null;
const state = (): string | undefined => screen.getByTestId('voice-bar').dataset.state;

describe('voice bar', () => {
  beforeEach(() => {
    useVoiceStore.setState({ call: null });
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: true });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the running cost beside the timer, plain, and "≈" when it is an estimate', () => {
    open('call', { cost: { usd: 0.0234, estimate: false } });
    render(<VoiceBar />);
    const timer = screen.getByTestId('voice-bar-timer');
    expect(timer.nextElementSibling).toBe(screen.getByTestId('voice-bar-cost'));
    expect(screen.getByTestId('voice-bar-cost').textContent).toBe('$0.023');
    act(() => useVoiceStore.getState().setCallCost({ usd: 0.12, estimate: true }));
    expect(screen.getByTestId('voice-bar-cost').textContent).toBe('≈ $0.12');
  });

  it('says "cost unknown" when the host has no price for the model', () => {
    open('call', { cost: { usd: null, estimate: false } });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-cost').textContent).toBe('cost unknown');
  });

  it('shows no cost until the host has said one', () => {
    open('call');
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar-cost')).toBeNull();
  });

  it('is absent with no session', () => {
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar')).toBeNull();
  });

  it('names the mode, in both modes', () => {
    open('call');
    const { rerender } = render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-head').textContent).toContain('On call');
    open('hands-free');
    rerender(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-head').textContent).toContain('Hands-free');
  });

  it('hands-free says what it is waiting for, naming the account address word', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, addressWord: 'jarvis' },
      loaded: true,
    });
    open('hands-free');
    render(<VoiceBar />);
    expect(state()).toBe('waiting');
    expect(note()).toBe('Start with “jarvis”');
    expect(note()).not.toContain('30');
  });

  it('a call at rest shows a live waveform, not the word Listening, and never asks for an address word', () => {
    open('call');
    render(<VoiceBar />);
    expect(state()).toBe('listening');
    expect(screen.getByTestId('voice-bar-wave')).toBeTruthy();
    expect(line()).not.toContain('Listening');
    expect(note()).toBeNull();
  });

  it('the waveform follows the input level and flattens when muted', () => {
    vi.useFakeTimers();
    open('call', { level: 1 });
    render(<VoiceBar />);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const bars = screen.getByTestId('voice-bar-wave').querySelectorAll('i');
    expect(bars.length).toBeGreaterThan(30);
    expect((bars[bars.length - 1] as HTMLElement).style.height).toBe('100%');
    act(() => {
      useVoiceStore.setState({ call: { ...base('call'), level: 1, muted: true } });
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const after = screen.getByTestId('voice-bar-wave').querySelectorAll('i');
    expect((after[after.length - 1] as HTMLElement).style.height).toBe('8%');
  });

  it('the bar reads left to right: mode, status, timer, cost, then the line and the controls', () => {
    open('call', { cost: { usd: 0.0234, estimate: false } });
    render(<VoiceBar />);
    const order = Array.from(
      screen.getByTestId('voice-bar').querySelector('.vb-row')!.children,
    ).map((el) => (el as HTMLElement).dataset.testid ?? el.className);
    expect(order).toEqual([
      'voice-bar-head',
      'voice-bar-status',
      'voice-bar-timer',
      'voice-bar-cost',
      'voice-bar-line',
      expect.stringContaining('vb-actions'),
    ]);
  });

  it('the cost keeps an empty place until the host sends one, so its arrival moves nothing', () => {
    open('call');
    const { container } = render(<VoiceBar />);
    expect(container.querySelector('.vb-cost-empty')).not.toBeNull();
    act(() => useVoiceStore.getState().setCallCost({ usd: 0.01, estimate: false }));
    expect(container.querySelector('.vb-cost-empty')).toBeNull();
  });

  it('the status slot is one short label with a tone, for each state', () => {
    const status = (): [string, string | undefined] => {
      const el = screen.getByTestId('voice-bar-status');
      return [el.textContent ?? '', el.dataset.tone];
    };
    open('call');
    const { rerender } = render(<VoiceBar />);
    expect(status()).toEqual(['Listening', 'ok']);
    open('call', { phase: 'thinking' as never });
    rerender(<VoiceBar />);
    expect(status()).toEqual(['Thinking…', 'busy']);
    open('call', { agentSpeaking: true });
    rerender(<VoiceBar />);
    expect(status()).toEqual(['Speaking', 'ok']);
    open('call', { muted: true });
    rerender(<VoiceBar />);
    expect(status()).toEqual(['Muted', 'muted']);
    open('call', { paused: 'button' });
    rerender(<VoiceBar />);
    expect(status()).toEqual(['Paused', 'idle']);
    open('call', { phase: 'connecting' as never });
    rerender(<VoiceBar />);
    expect(status()).toEqual(['Connecting…', 'busy']);
    open('hands-free', { transcript: 'patch hello' });
    rerender(<VoiceBar />);
    expect(status()).toEqual(['Hearing you', 'ok']);
  });

  it('hands-free status names the address word in a few characters', () => {
    open('hands-free');
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-status').textContent).toBe('Say “patch”');
  });

  it('a flat line (no meter) is marked when thinking, paused, connecting or muted, and not while listening', () => {
    const flat = (): boolean => screen.getByTestId('voice-bar-line').hasAttribute('data-flat');
    open('call');
    const { rerender } = render(<VoiceBar />);
    expect(flat()).toBe(false);
    for (const over of [
      { phase: 'thinking' as never },
      { paused: 'button' as PauseReason },
      { phase: 'connecting' as never },
      { muted: true },
    ]) {
      open('call', over);
      rerender(<VoiceBar />);
      expect(flat()).toBe(true);
    }
  });

  it('a direct call keeps its engines out of the bar, in an info slot and the mode label tooltip', () => {
    open('call', {
      direct: {
        setup: 'Parakeet · Kokoro voice',
        status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
      },
    });
    render(<VoiceBar />);
    const slot = screen.getByTestId('voice-bar-engines');
    expect(slot.textContent).toContain('Direct');
    expect(slot.querySelector('button[aria-label="Engines"]')).not.toBeNull();
    expect(slot.querySelector('[role="tooltip"]')!.textContent).toContain(
      'Parakeet · Kokoro voice',
    );
    expect(screen.getByTestId('voice-bar-head').getAttribute('title')).toContain(
      'Parakeet · Kokoro voice',
    );
  });

  it('a call on a voice agent has no engines slot', () => {
    open('call');
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar-engines')).toBeNull();
  });

  it('mute is always a struck-through mic', () => {
    open('call');
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-mute').querySelector('svg.lucide-mic-off')).not.toBeNull();
  });

  it('says it is hearing the user, leaving the words themselves to the chat', () => {
    open('hands-free', { transcript: 'patch what is agent two' });
    render(<VoiceBar />);
    expect(state()).toBe('hearing');
    expect(screen.getByTestId('voice-bar')).not.toHaveTextContent('what is agent two');
  });

  it('hands-free says Hearing you while the host’s VAD hears speech, before any words exist', () => {
    open('hands-free', { phase: 'transcribing' });
    render(<VoiceBar />);
    expect(state()).toBe('hearing');
    expect(screen.getByTestId('voice-bar-hearing')).toHaveTextContent('Hearing you');
  });

  it('shows the follow-up window with the seconds left, and stops saying it waits for the address word', () => {
    vi.useFakeTimers();
    open('hands-free', { followUpUntil: Date.now() + 24_000 });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-follow-up')).toHaveTextContent('24s');
    expect(state()).toBe('listening');
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByTestId('voice-bar-follow-up')).toHaveTextContent('19s');
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(screen.queryByTestId('voice-bar-follow-up')).toBeNull();
    expect(state()).toBe('waiting');
    vi.useRealTimers();
  });

  it('shows no follow-up countdown in a call, or while Patch is speaking', () => {
    open('call', { followUpUntil: Date.now() + 20_000 });
    const { unmount } = render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar-follow-up')).toBeNull();
    unmount();
    open('hands-free', { followUpUntil: Date.now() + 20_000, agentSpeaking: true });
    render(<VoiceBar />);
    expect(screen.queryByTestId('voice-bar-follow-up')).toBeNull();
  });

  it('shows a dropped utterance as heard-not-sent, then returns to waiting', () => {
    vi.useFakeTimers();
    open('hands-free', { unaddressed: 'hello, hello, how is it going' });
    render(<VoiceBar />);
    expect(state()).toBe('heard');
    expect(note()).toContain('not addressed, so not sent');
    act(() => {
      vi.advanceTimersByTime(HEARD_LINGER_MS + 10);
    });
    expect(useVoiceStore.getState().call?.unaddressed).toBeNull();
    expect(state()).toBe('waiting');
  });

  it('runs an m:ss timer off the session start', () => {
    vi.useFakeTimers();
    open('call', { startedAt: Date.now() });
    const { rerender } = render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-timer').textContent).toBe('0:00');
    act(() => {
      vi.advanceTimersByTime(62_000);
    });
    rerender(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-timer').textContent).toBe('1:02');
  });

  it('mute, mode switch and end all reach the live session', () => {
    const mute = vi.spyOn(voiceController, 'toggleCallMute').mockImplementation(() => {});
    const mode = vi.spyOn(voiceController, 'setCallMode').mockImplementation(() => {});
    const end = vi.spyOn(voiceController, 'endVoiceCall').mockImplementation(() => {});
    open('hands-free');
    render(<VoiceBar />);
    fireEvent.click(screen.getByTestId('voice-bar-mute'));
    fireEvent.click(screen.getByTestId('voice-bar-mode'));
    fireEvent.click(screen.getByTestId('voice-bar-end'));
    expect(mute).toHaveBeenCalled();
    // Hands-free switches to a call, and vice versa.
    expect(mode).toHaveBeenCalledWith('call');
    expect(end).toHaveBeenCalled();
  });

  it('pause sits beside end and pauses the call', () => {
    const pause = vi.spyOn(voiceController, 'pauseVoiceCall').mockImplementation(() => {});
    open('call');
    render(<VoiceBar />);
    fireEvent.click(screen.getByTestId('voice-bar-pause'));
    expect(pause).toHaveBeenCalled();
  });

  it('a paused call reads Paused with Resume and End only', () => {
    const resume = vi
      .spyOn(voiceController, 'resumeVoiceCall')
      .mockImplementation(() => Promise.resolve());
    open('call', { paused: 'button' });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar').dataset.state).toBe('paused');
    expect(line()).toBe('Paused');
    expect(note()).toBeNull();
    expect(screen.queryByTestId('voice-bar-mute')).toBeNull();
    expect(screen.queryByTestId('voice-bar-mode')).toBeNull();
    expect(screen.queryByTestId('voice-bar-pause')).toBeNull();
    expect(screen.getByTestId('voice-bar-end')).toBeTruthy();
    fireEvent.click(screen.getByTestId('voice-bar-resume'));
    expect(resume).toHaveBeenCalled();
  });

  it('the timer stops while the call is paused and carries on from where it was after Resume', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    open('call', { startedAt: Date.now() });
    render(<VoiceBar />);
    const timer = (): string => screen.getByTestId('voice-bar-timer').textContent ?? '';
    act(() => void vi.advanceTimersByTime(65_000));
    expect(timer()).toBe('1:05');
    act(() => useVoiceStore.getState().setCallPaused('quiet'));
    act(() => void vi.advanceTimersByTime(190_000));
    expect(timer()).toBe('1:05');
    expect(line()).toBe('Paused');
    act(() => useVoiceStore.getState().setCallPaused(null));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(timer()).toBe('1:15');
  });

  it('says Connecting… with no note and no waveform until the host answers', () => {
    open('hands-free', { phase: 'connecting' as never });
    render(<VoiceBar />);
    expect(screen.getByTestId('voice-bar-connecting').textContent).toBe('Connecting.');
    expect(note()).toBeNull();
    expect(screen.queryByTestId('voice-bar-wave')).toBeNull();
  });

  it('says Lost contact while a dropped line is being resumed, over whatever it was doing', () => {
    open('call', { phase: 'speaking' as never, reconnecting: true, agentSpeaking: true });
    render(<VoiceBar />);
    expect(state()).toBe('reconnecting');
    expect(screen.getByTestId('voice-bar-connecting').textContent).toBe('Lost contact');
    expect(note()).toBeNull();
  });

  it('reports the turn cycle: thinking, then speaking — the reply itself streams into the chat', () => {
    const rest = {
      mode: 'call' as const,
      transcript: '',
      unaddressed: null,
      lastLine: '',
      agentSpeaking: false,
      reconnecting: false,
    };
    expect(describeLine({ ...rest, phase: 'thinking' }, 'Manager', 'patch').state).toBe('thinking');
    const speaking = describeLine(
      { ...rest, phase: 'speaking', lastLine: 'agent two is deploying' },
      'Manager',
      'patch',
    );
    expect(speaking.state).toBe('speaking');
    expect(speaking.text).toBe('Speaking');
  });

  it('a live transcript wins over the last dropped utterance', () => {
    const l = describeLine(
      {
        mode: 'hands-free',
        phase: 'transcribing',
        agentSpeaking: false,
        transcript: 'patch stop',
        unaddressed: 'earlier chatter',
        lastLine: '',
        reconnecting: false,
      },
      'Manager',
      'patch',
    );
    expect(l.state).toBe('hearing');
    expect(l.text).toBe('Hearing you');
  });
});

describe('voice bar — video and spend warnings', () => {
  beforeEach(() => {
    useVoiceStore.setState({ call: null });
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: true });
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
    const agent = structuredClone(DEFAULT_PREFERENCES.voiceAgent);
    agent.provider = 'elevenlabs';
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, voiceAgent: agent },
      loaded: true,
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
