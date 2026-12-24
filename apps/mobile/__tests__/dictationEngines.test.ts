// The two failures the dictation rewrite fixed: a phone recogniser restart in
// flight when finish() runs, and a stream failure that two paths could report.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { encodeAudio } from '@patch/wire/audio';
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
