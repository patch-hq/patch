// The two failures the dictation rewrite fixed: a phone recogniser restart in
// flight when finish() runs, and a stream failure that two paths could report.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { encodeAudio } from '@patch/wire/audio';
import { usePresenceStore } from '@patch/client';
import type { PhoneSpeechEvent } from '../src/lib/phoneSpeech';

const api = {
  me: vi.fn(),
  voiceToken: vi.fn(),
  voiceTranscribe: vi.fn(),
};
vi.mock('../src/api/rest', () => ({ api }));

let micOnFrame: ((pcm: Int16Array) => void) | undefined;
const startMicCaptureMock = vi.fn(async (onFrame: (pcm: Int16Array) => void) => {
  micOnFrame = onFrame;
});
const stopMicCaptureMock = vi.fn(async () => undefined);
vi.mock('../src/lib/voiceMic', () => ({
  startMicCapture: startMicCaptureMock,
  stopMicCapture: stopMicCaptureMock,
}));

interface FakeSession {
  emit: (ev: PhoneSpeechEvent) => void;
  stop: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
}
const sessions: FakeSession[] = [];
let holdNextListen: Promise<void> | null = null;
const startPhoneSpeechMock = vi.fn(async (onEvent: (ev: PhoneSpeechEvent) => void) => {
  const session: FakeSession = {
    emit: onEvent,
    stop: vi.fn(async () => onEvent({ type: 'end' })),
    cancel: vi.fn(async () => undefined),
  };
  sessions.push(session);
  const hold = holdNextListen;
  holdNextListen = null;
  await hold;
  return session;
});
vi.mock('../src/lib/phoneSpeech', () => ({ startPhoneSpeech: startPhoneSpeechMock }));

async function flush(n = 30): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}
const speak = (ms: number): void => {
  for (let i = 0; i < Math.ceil(ms / 40); i++) micOnFrame!(new Int16Array(640));
};

beforeEach(async () => {
  installFakeWebSocket();
  vi.clearAllMocks();
  sessions.length = 0;
  (await import('../src/lib/dictation')).__resetDictationAudio();
  api.me.mockResolvedValue({ account: { accountId: 'a' }, surface: { surfaceId: 's' } });
  api.voiceToken.mockResolvedValue({ token: 't', sessionId: 'sess', audioUrl: '/a', expiresAt: 0 });
  startMicCaptureMock.mockImplementation(async (onFrame) => {
    micOnFrame = onFrame;
  });
  stopMicCaptureMock.mockImplementation(async () => undefined);
});
afterEach(() => restoreWebSocket());

describe('phone engine — finish while the recogniser is restarting', () => {
  it('waits for the new session, stops it, and finishes with the words heard', async () => {
    const { startDictation } = await import('../src/lib/dictation');
    const onError = vi.fn();
    const handle = startDictation('c1', vi.fn(), onError, vi.fn(), { engine: 'phone' });
    await flush();
    speak(400);
    sessions[0]!.emit({ type: 'partial', text: 'buy oat' });

    let release!: () => void;
    holdNextListen = new Promise<void>((r) => (release = r));
    sessions[0]!.emit({ type: 'end' }); // the recogniser ends by itself; a new session is opening
    await flush();
    expect(sessions).toHaveLength(2);

    const done = handle.finish(true);
    await flush();
    release();
    expect(await done).toEqual({ kind: 'text', text: 'buy oat' });
    expect(sessions[1]!.stop).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('a discard during the restart cancels the new session instead of leaking it', async () => {
    const { startDictation } = await import('../src/lib/dictation');
    const handle = startDictation('c1', vi.fn(), vi.fn(), vi.fn(), { engine: 'phone' });
    await flush();
    let release!: () => void;
    holdNextListen = new Promise<void>((r) => (release = r));
    sessions[0]!.emit({ type: 'end' });
    const done = handle.finish(false);
    await flush();
    release();
    expect(await done).toEqual({ kind: 'discarded' });
    expect(sessions[1]!.cancel).toHaveBeenCalledTimes(1);
  });
});

describe('stream engine — a failed live leg loses nothing and is said once', () => {
  async function start(): Promise<{
    handle: import('../src/lib/dictation').DictationHandle;
    onError: ReturnType<typeof vi.fn>;
    onLiveLost: ReturnType<typeof vi.fn>;
    ws: FakeWebSocket;
  }> {
    const { startDictation } = await import('../src/lib/dictation');
    const onError = vi.fn();
    const onLiveLost = vi.fn();
    const handle = startDictation('c1', vi.fn(), onError, vi.fn(), {
      engine: 'stream',
      onLiveLost,
    });
    await flush();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    speak(400);
    ws.emitMessage(
      encodeAudio({ type: 'audio.transcript_partial', sessionId: 'sess', text: 'buy oat' }),
    );
    return { handle, onError, onLiveLost, ws };
  }
  const hostFails = (ws: FakeWebSocket): void =>
    ws.emitMessage(
      encodeAudio({
        type: 'audio.error',
        code: 'deepgram_unavailable',
        message: 'boom',
        sessionId: 'sess',
      }),
    );

  it('before finish: the live words stop, it is said once, and finish reads the recording', async () => {
    api.voiceTranscribe.mockResolvedValue({ ok: true, transcript: 'buy oat milk' });
    const { handle, onError, onLiveLost, ws } = await start();
    hostFails(ws);
    hostFails(ws);
    expect(onLiveLost).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(await handle.finish(true)).toEqual({ kind: 'text', text: 'buy oat milk' });
    expect(api.voiceTranscribe).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('while finish waits for the words: the recording is read in their place', async () => {
    api.voiceTranscribe.mockResolvedValue({ ok: true, transcript: 'buy oat milk' });
    const { handle, onError, ws } = await start();
    const done = handle.finish(true);
    await flush();
    hostFails(ws);
    expect(await done).toEqual({ kind: 'text', text: 'buy oat milk' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('while finish is still stopping the mic: the failure is not lost to a 15s timeout', async () => {
    api.voiceTranscribe.mockResolvedValue({ ok: true, transcript: 'buy oat milk' });
    const { handle, ws } = await start();
    let stopped!: () => void;
    stopMicCaptureMock.mockImplementationOnce(
      () => new Promise<undefined>((r) => (stopped = () => r(undefined))),
    );
    const done = handle.finish(true);
    await flush();
    hostFails(ws);
    stopped();
    expect(await done).toEqual({ kind: 'text', text: 'buy oat milk' });
  });

  it('a read that fails keeps the whole recording, which Try again reads', async () => {
    api.voiceTranscribe.mockRejectedValue(new Error('server down'));
    const { handle, ws } = await start();
    hostFails(ws);
    const outcome = await handle.finish(true);
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'server down' });
    expect((outcome as { reading: { pcm: Int16Array } }).reading.pcm.length).toBe(10 * 640);
  });
});

describe('stream engine — a dropped socket is carried on from the words the host settled', () => {
  const samplesSent = (ws: FakeWebSocket): number =>
    ws.sent.reduce<number>((n, d) => n + (d instanceof ArrayBuffer ? d.byteLength / 2 : 0), 0);
  const settle = (ws: FakeWebSocket, samples: number, text: string): void =>
    ws.emitMessage(
      encodeAudio({ type: 'audio.dictation_confirmed', sessionId: 'sess', samples, text }),
    );

  async function start(connection: 'connected' | 'offline', hostSettles = true) {
    api.voiceToken.mockResolvedValue({
      token: 't',
      sessionId: 'sess',
      audioUrl: '/a',
      expiresAt: 0,
      ...(hostSettles ? { resumable: true } : {}),
    });
    usePresenceStore.setState({ connection });
    const { startDictation } = await import('../src/lib/dictation');
    const onPartial = vi.fn();
    const onLiveLost = vi.fn();
    const handle = startDictation('c1', onPartial, vi.fn(), vi.fn(), {
      engine: 'stream',
      onLiveLost,
    });
    await flush();
    const first = FakeWebSocket.instances[0]!;
    first.emitOpen();
    return { handle, onPartial, onLiveLost, first };
  }

  it('opens a new session that is given only the audio after the settled mark, and joins the words', async () => {
    const { handle, onPartial, first } = await start('connected');
    speak(400); // 10 frames of 640
    settle(first, 4 * 640, 'one two');
    speak(200); // 5 more
    first.emitClose(1006, 'gone');
    await flush();
    const second = FakeWebSocket.instances[1]!;
    expect(second).toBeDefined();
    second.emitOpen();
    expect(samplesSent(second)).toBe(11 * 640);
    expect(JSON.parse(second.sent[0] as string)).toMatchObject({ resumable: true });
    second.emitMessage(
      encodeAudio({ type: 'audio.transcript_partial', sessionId: 'sess', text: 'three' }),
    );
    expect(onPartial).toHaveBeenLastCalledWith('one two three');
    const done = handle.finish(true);
    await flush();
    second.emitMessage(
      encodeAudio({ type: 'audio.transcript_final', sessionId: 'sess', text: 'three four' }),
    );
    expect(await done).toEqual({ kind: 'text', text: 'one two three four' });
    expect(api.voiceTranscribe).not.toHaveBeenCalled();
  });

  it('with the link down says the live words stopped, and the stop reads only what is after the mark', async () => {
    api.voiceTranscribe.mockResolvedValue({ ok: true, transcript: 'three four' });
    const { handle, onLiveLost, first } = await start('offline');
    speak(400);
    settle(first, 2 * 640, 'one two');
    first.emitClose(1006, 'gone');
    await flush();
    expect(onLiveLost).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(await handle.finish(true)).toEqual({ kind: 'text', text: 'one two three four' });
    expect(api.voiceTranscribe).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('opens the session again when the link returns, and says the live words are back', async () => {
    const { onLiveLost, first } = await start('offline');
    speak(400);
    first.emitClose(1006, 'gone');
    await flush();
    usePresenceStore.setState({ connection: 'connected' });
    await flush();
    const second = FakeWebSocket.instances[1]!;
    second.emitOpen();
    expect(samplesSent(second)).toBe(10 * 640);
    second.emitMessage(
      encodeAudio({ type: 'audio.transcript_partial', sessionId: 'sess', text: 'hello' }),
    );
    expect(onLiveLost.mock.calls.map((c) => (c[0] === null ? null : 'notice'))).toEqual([
      'notice',
      null,
    ]);
  });

  it('a tail read that fails keeps the whole recording for Try again', async () => {
    api.voiceTranscribe.mockRejectedValue(new Error('server down'));
    const { handle, first } = await start('offline');
    speak(400);
    settle(first, 2 * 640, 'one two');
    first.emitClose(1006, 'gone');
    await flush();
    const outcome = await handle.finish(true);
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'server down' });
    expect((outcome as { reading: { pcm: Int16Array } }).reading.pcm.length).toBe(10 * 640);
  });

  it('a tail too short to read is not sent; the settled words are the transcript', async () => {
    const { handle, first } = await start('offline');
    speak(400);
    settle(first, 10 * 640 - 100, 'one two');
    first.emitClose(1006, 'gone');
    await flush();
    expect(await handle.finish(true)).toEqual({ kind: 'text', text: 'one two' });
    expect(api.voiceTranscribe).not.toHaveBeenCalled();
  });

  it('an older host, which the token does not promise settled words from, is not asked, and a drop only stops the live words', async () => {
    api.voiceTranscribe.mockResolvedValue({ ok: true, transcript: 'one two three' });
    const { handle, onLiveLost, first } = await start('connected', false);
    expect(JSON.parse(first.sent[0] as string)).not.toHaveProperty('resumable');
    speak(400);
    first.emitClose(1006, 'gone');
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(onLiveLost).toHaveBeenCalledTimes(1);
    expect(await handle.finish(true)).toEqual({ kind: 'text', text: 'one two three' });
  });
});
