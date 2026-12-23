// lib/speakInterrupt.ts — an `auto-notify` interrupt spoken with no session
// open. One at a time: a second replaces the first, and neither the replaced
// one's socket nor a finished one can end a session that is not theirs.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useUiStore } from '../src/stores/uiStore';

const { meMock, voiceTokenMock } = vi.hoisted(() => ({
  meMock: vi.fn(),
  voiceTokenMock: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({ api: { me: meMock, voiceToken: voiceTokenMock } }));

const { startTtsMock, stopTtsMock, writeTtsMock } = vi.hoisted(() => ({
  startTtsMock: vi.fn(async () => undefined),
  stopTtsMock: vi.fn(async () => undefined),
  writeTtsMock: vi.fn(),
}));
vi.mock('../src/lib/voiceTts', () => ({
  startTtsPlayback: startTtsMock,
  stopTtsPlayback: stopTtsMock,
  writeTtsPcm: writeTtsMock,
}));

const { gapMock } = vi.hoisted(() => ({ gapMock: vi.fn() }));
vi.mock('@patch/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@patch/client')>()),
  voiceGap: gapMock,
}));

import { speakInterrupt } from '../src/lib/speakInterrupt';

async function flush(n = 12): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

let tokenSeq = 0;
beforeEach(() => {
  installFakeWebSocket();
  vi.clearAllMocks();
  gapMock.mockReturnValue(null);
  tokenSeq = 0;
  meMock.mockResolvedValue({
    account: { accountId: 'acc1', userPublicKey: 'k', createdAt: 0 },
    surface: { surfaceId: 'surf1', surfaceKind: 'mobile', label: 'l', issuedAt: 0 },
  });
  voiceTokenMock.mockImplementation(async () => {
    tokenSeq += 1;
    return {
      token: `t${tokenSeq}`,
      sessionId: `s${tokenSeq}`,
      audioUrl: `/audio/s${tokenSeq}`,
      expiresAt: 0,
    };
  });
  useVoiceStore.setState({ activeSession: null });
  useUiStore.setState({ errors: [] });
});

afterEach(() => {
  restoreWebSocket();
});

describe('speakInterrupt', () => {
  it('speaks the message on its own session', async () => {
    speakInterrupt('call1', 'c1', 'the bus is late');
    await flush();
    const ws = FakeWebSocket.last();
    ws.emitOpen();
    const sent = ws.sent.map((s) => JSON.parse(String(s)) as { type: string; text?: string });
    expect(sent.map((f) => f.type)).toEqual(['audio.session_start', 'audio.speak']);
    expect(sent[1]!.text).toBe('the bus is late');
  });

  it('an alert that cannot be spoken here opens nothing and shows nothing', async () => {
    gapMock.mockReturnValue({ message: 'No voice is set up', fix: { page: 'read-aloud' } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    speakInterrupt('call1', 'c1', 'the bus is late');
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(meMock).not.toHaveBeenCalled();
    expect(JSON.stringify(useUiStore.getState())).not.toContain('No voice is set up');
    expect(useUiStore.getState().errors).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      '[speak]',
      'call1',
      expect.stringContaining('No voice is set up'),
    );
  });

  it('does nothing while a call is open (the host speaks into it)', async () => {
    useVoiceStore.setState({
      activeSession: { sessionId: 's', chatId: 'c1', audioUrl: '/a', startedAt: 0 },
    });
    speakInterrupt('call1', 'c1', 'x');
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('a second interrupt replaces the first: the first socket closing does not end the second', async () => {
    speakInterrupt('call1', 'c1', 'first');
    await flush();
    const first = FakeWebSocket.last();
    first.emitOpen();

    speakInterrupt('call1', 'c1', 'second');
    await flush();
    const second = FakeWebSocket.last();
    expect(second).not.toBe(first);
    second.emitOpen();
    expect(first.close).toHaveBeenCalled();

    // The replaced session's socket reports its close AFTER the new one is up.
    first.emitClose();
    await flush();
    expect(second.close).not.toHaveBeenCalled();
  });

  it('two interrupts started together leave one live socket', async () => {
    speakInterrupt('call1', 'c1', 'a');
    speakInterrupt('call1', 'c1', 'b');
    await flush(30);
    const live = FakeWebSocket.instances.filter((w) => w.readyState !== FakeWebSocket.CLOSED);
    expect(live).toHaveLength(1);
  });

  it('holds the interrupt open until the speech sent has played, even if the host closes first', async () => {
    vi.useFakeTimers();
    try {
      speakInterrupt('call1', 'c1', 'hello');
      await flush();
      const ws = FakeWebSocket.last();
      ws.emitOpen();
      // Three seconds of speech arrives at once, then tts_end and the host's close.
      ws.emitMessage(new Int16Array(72_000).buffer);
      ws.emitMessage(JSON.stringify({ type: 'audio.tts_end', sessionId: 's1' }));
      ws.emitClose();
      await flush();
      stopTtsMock.mockClear();
      vi.advanceTimersByTime(2_900);
      await flush();
      expect(stopTtsMock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      await flush();
      expect(stopTtsMock).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a finished interrupt does not stop the sink or audio mode of a call that has since started', async () => {
    speakInterrupt('call1', 'c1', 'x');
    await flush();
    const ws = FakeWebSocket.last();
    ws.emitOpen();
    // A call comes up while the interrupt is still speaking.
    useVoiceStore.setState({
      activeSession: { sessionId: 'call', chatId: 'c1', audioUrl: '/a', startedAt: 0 },
    });
    stopTtsMock.mockClear();

    ws.emitMessage(JSON.stringify({ type: 'audio.tts_end', sessionId: 's1' }));
    await flush();

    expect(stopTtsMock).not.toHaveBeenCalled();
  });

  it('an interrupt still minting its token when a call starts gives way: no socket, no sink, no audio mode', async () => {
    let resolveToken!: (v: Awaited<ReturnType<typeof voiceTokenMock>>) => void;
    voiceTokenMock.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveToken = res;
        }),
    );
    speakInterrupt('call1', 'c1', 'x');
    await flush();
    // The user starts a call meanwhile.
    useVoiceStore.setState({
      activeSession: { sessionId: 'call', chatId: 'c1', audioUrl: '/a', startedAt: 0 },
    });
    resolveToken({ token: 't', sessionId: 's', audioUrl: '/audio/s', expiresAt: 0 });
    await flush(30);

    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(startTtsMock).not.toHaveBeenCalled();
  });

  it('says what happened: opened, first audio, playback, end and the close reason, sent to the host before it closes', async () => {
    speakInterrupt('call1', 'c1', 'hello');
    await flush();
    const ws = FakeWebSocket.last();
    ws.emitOpen();
    ws.emitMessage(new Int16Array([1, 2, 3, 4]).buffer);
    ws.emitMessage(JSON.stringify({ type: 'audio.tts_end', sessionId: 's1' }));
    await flush();
    const frames = ws.sent
      .map(
        (s) =>
          JSON.parse(String(s)) as {
            type: string;
            entries?: { step: string; callId: string; detail?: string }[];
          },
      )
      .filter((f) => f.type === 'audio.call_log');
    expect(frames).toHaveLength(1);
    expect(frames[0]!.entries!.map((e) => e.step)).toEqual([
      'speak_received',
      'open',
      'first_audio',
      'playback_start',
      'playback_end',
      'closed',
    ]);
    expect(frames[0]!.entries!.at(-1)).toMatchObject({ detail: 'spoken', callId: 'call1' });
  });

  it('a host that closes the socket first is recorded as such, with no audio', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    speakInterrupt('call2', 'c1', 'hello');
    await flush();
    const ws = FakeWebSocket.last();
    ws.emitOpen();
    ws.emitClose();
    await flush();
    const line = info.mock.calls.find((c) => c[0] === '[speak]');
    expect(String(line?.[2])).toContain('closed(closed by the host)');
    expect(String(line?.[2])).not.toContain('first_audio');
    info.mockRestore();
  });
});
