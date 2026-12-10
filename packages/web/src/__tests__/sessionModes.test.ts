// spec/07 § Modes — the surface half. One session, two policies: the
// toggle must reach the open session rather than reopening it, and an utterance
// the host heard but did not send must not be echoed into the chat.

import { DEFAULT_MIN_SPEECH_MS, DEFAULT_VAD_THRESHOLD } from '@patch/wire/silero-vad';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { __setAudioOpenerForTests } from '../lib/callDriver.js';
import { startVoiceCall, setCallMode, endVoiceCall } from '../lib/voiceController.js';
import { fakeHost, SELF } from './helpers/calls.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import type {
  AudioSession,
  AudioSessionCallbacks,
  OpenAudioSessionOpts,
} from '../lib/audioSession.js';

let lastCallbacks: AudioSessionCallbacks | undefined;
let lastOpts: OpenAudioSessionOpts | undefined;
const modeSpy = vi.fn();

function stubOpener(opts: OpenAudioSessionOpts): Promise<AudioSession> {
  lastCallbacks = opts.callbacks;
  lastOpts = opts;
  return Promise.resolve({
    sessionId: 'sess-1',
    chatId: opts.chatId,
    setMuted: () => {},
    setSessionMode: (t) => modeSpy(t),
    speak: () => {},
    sendPcm: () => {},
    finishDictation: () => {},
    isMuted: () => false,
    send: () => true,
    end: () => {},
  });
}

/** Start a call and wait for the host's record to bring the line up. */
async function startUp(...args: Parameters<typeof startVoiceCall>): Promise<void> {
  lastCallbacks = undefined;
  await startVoiceCall(...args);
  await vi.waitFor(() => expect(lastCallbacks).toBeDefined());
}

describe('call modes', () => {
  beforeEach(() => {
    fakeHost();
    __setAudioOpenerForTests(stubOpener);
    modeSpy.mockClear();
    lastCallbacks = undefined;
    lastOpts = undefined;
    useVoiceStore.setState({ call: null, note: null, session: null });
    useChatStore.setState({ chats: {}, timelines: {} });
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: true });
  });
  afterEach(() => {
    endVoiceCall();
    __setAudioOpenerForTests(null);
    vi.restoreAllMocks();
  });

  it('opens live by default, and carries the mode and address word into the session', async () => {
    await startUp('c1');
    expect(useVoiceStore.getState().call?.mode).toBe('call');
    expect(lastOpts?.mode).toBe('call');

    endVoiceCall();
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, addressWord: 'jarvis' },
      loaded: true,
    });
    await startUp('c1', 'hands-free');
    expect(useVoiceStore.getState().call?.mode).toBe('hands-free');
    expect(lastOpts?.mode).toBe('hands-free');
    expect(lastOpts?.addressWord).toBe('jarvis');
  });

  it('carries no address word until the preferences have actually loaded', async () => {
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES, loaded: false });
    await startUp('c1', 'hands-free');
    expect(lastOpts?.addressWord).toBeUndefined();
  });

  it('flipping mode reaches the open session without reopening it', async () => {
    await startUp('c1', 'hands-free');
    const openedAt = useVoiceStore.getState().call?.startedAt;
    setCallMode('call');
    expect(modeSpy).toHaveBeenCalledWith('call');
    expect(useVoiceStore.getState().call?.mode).toBe('call');
    // Same session: nothing was torn down, so the call is the same call.
    expect(useVoiceStore.getState().call?.startedAt).toBe(openedAt);
    // Flipping to what it already is does nothing at all.
    setCallMode('call');
    expect(modeSpy).toHaveBeenCalledTimes(1);
  });

  it('carries the follow-up window, 30 s by default, and only when it is on', async () => {
    await startVoiceCall('c1', 'hands-free');
    expect(lastOpts?.followUpSeconds).toBe(30);
    endVoiceCall();
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, handsFreeFollowUpSeconds: 0 },
      loaded: true,
    });
    await startVoiceCall('c1', 'hands-free');
    expect(lastOpts?.followUpSeconds).toBeUndefined();
  });

  it('carries the account’s direct-call speech settings so the host ends utterances as a direct call does', async () => {
    await startVoiceCall('c1', 'hands-free');
    expect(lastOpts?.speech).toEqual({
      turnComplete: 0.5,
      vadThreshold: DEFAULT_VAD_THRESHOLD,
      minSpeechMs: DEFAULT_MIN_SPEECH_MS,
    });
    endVoiceCall();
    usePreferencesStore.setState({
      preferences: {
        ...DEFAULT_PREFERENCES,
        directCallTurnComplete: 0.7,
        directCallVadThreshold: 0.6,
        directCallMinSpeechMs: 400,
      },
      loaded: true,
    });
    await startVoiceCall('c1', 'hands-free');
    expect(lastOpts?.speech).toEqual({ turnComplete: 0.7, vadThreshold: 0.6, minSpeechMs: 400 });
  });

  it('the host opening the follow-up window is kept as when it closes, and closing it clears it', async () => {
    await startVoiceCall('c1', 'hands-free');
    const t = Date.now();
    lastCallbacks?.onFollowUp?.(30);
    const until = useVoiceStore.getState().call?.followUpUntil ?? 0;
    expect(until).toBeGreaterThanOrEqual(t + 30_000);
    lastCallbacks?.onFollowUp?.(0);
    expect(useVoiceStore.getState().call?.followUpUntil).toBeNull();
  });

  it('a call this surface runs with the provider itself cannot be gated in place: hands-free reopens it relayed on the same chat', async () => {
    const opened: Array<OpenAudioSessionOpts> = [];
    __setAudioOpenerForTests((opts) => {
      opened.push(opts);
      return stubOpener(opts).then((s) => ({ ...s, runsDirect: () => opened.length === 1 }));
    });
    await startVoiceCall('c1', 'call');
    await vi.waitFor(() => expect(useVoiceStore.getState().session).not.toBeNull());
    setCallMode('hands-free');
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[1]).toMatchObject({ chatId: 'c1', mode: 'hands-free' });
    expect(useVoiceStore.getState().call?.mode).toBe('hands-free');
    expect(modeSpy).not.toHaveBeenCalled();
  });

  it('an unaddressed utterance is shown as heard, and never echoed into the chat', async () => {
    await startUp('c1', 'hands-free');
    lastCallbacks?.onTranscriptFinal('so then I said render the whole wall', false);
    expect(useVoiceStore.getState().call?.unaddressed).toBe('so then I said render the whole wall');
    expect(useVoiceStore.getState().call?.lastLine).toBe('');
    expect(useChatStore.getState().timelines['c1'] ?? []).toHaveLength(0);
  });

  it('an addressed utterance clears the heard line; the chat gets it from the host stream, not a local echo', async () => {
    await startUp('c1', 'hands-free');
    lastCallbacks?.onTranscriptFinal('not for you', false);
    lastCallbacks?.onTranscriptFinal('patch what is agent two doing', true);
    expect(useVoiceStore.getState().call?.unaddressed).toBeNull();
    // The host streams the spoken turn into the chat; the call no longer echoes it locally.
    expect(useChatStore.getState().timelines['c1'] ?? []).toHaveLength(0);
  });

  it('clears the call state when the host records the call as held by another device', async () => {
    await startUp('c1');
    const record = Object.values(useVoiceStore.getState().calls.calls)[0]!;
    // A live call defers the post-deploy reload (lib/liveUpdate.ts), so a call that
    // moved away must not stay set over a dead socket.
    useVoiceStore
      .getState()
      .applyCallRecord({ ...record, surfaceId: 'other', rev: record.rev + 1 }, SELF);
    expect(useVoiceStore.getState().call).toBeNull();
  });

  it('a close after the user already hung up is a no-op, not a second teardown', async () => {
    await startUp('c1');
    const cb = lastCallbacks!;
    endVoiceCall();
    expect(useVoiceStore.getState().call).toBeNull();
    expect(() => cb.onClose()).not.toThrow();
    expect(useVoiceStore.getState().call).toBeNull();
  });
});
