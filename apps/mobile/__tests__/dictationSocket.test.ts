// lib/dictationSocket.ts and lib/dictationCapture.ts on their own.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { encodeAudio } from '@patch/wire/audio';

const api = { me: vi.fn(), voiceToken: vi.fn() };
vi.mock('../src/api/rest', () => ({ api }));
const startMic = vi.fn(async (_f: (pcm: Int16Array) => void) => undefined);
const stopMic = vi.fn(async () => undefined);
vi.mock('../src/lib/voiceMic', () => ({ startMicCapture: startMic, stopMicCapture: stopMic }));

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const types = (ws: FakeWebSocket): string[] =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d).type);

beforeEach(() => {
  installFakeWebSocket();
  vi.clearAllMocks();
  api.me.mockResolvedValue({ account: { accountId: 'a' }, surface: { surfaceId: 's' } });
  api.voiceToken.mockResolvedValue({ token: 't', sessionId: 'sess', audioUrl: '/a', expiresAt: 0 });
});
afterEach(() => restoreWebSocket());

describe('openNoteSocket', () => {
  async function open(policy: 'preview' | 'authoritative') {
    const { openNoteSocket } = await import('../src/lib/dictationSocket');
    const onFrame = vi.fn();
    const onFail = vi.fn();
    const socket = openNoteSocket('c1', policy, { onFrame, onFail });
    await flush();
    return { socket, onFrame, onFail, ws: FakeWebSocket.instances[0]! };
  }

  it('queues audio and the finish request until open, then sends them in order after session_start', async () => {
    const { socket, ws } = await open('authoritative');
    socket.send(new Int16Array(4));
    socket.finish();
    expect(ws.sent).toHaveLength(0);
    ws.emitOpen();
    expect(types(ws)).toEqual(['audio.session_start', 'audio.pcm16', 'audio.dictation_finish']);
    expect(socket.opened).toBe(true);
  });

  it('close ends the session as cancelled — never committed — and then goes quiet', async () => {
    const { socket, onFail, ws } = await open('authoritative');
    ws.emitOpen();
    socket.close();
    expect(JSON.parse(ws.sent.at(-1) as string)).toEqual({
      type: 'audio.session_end',
      reason: 'cancelled',
    });
    ws.emitError();
    expect(onFail).not.toHaveBeenCalled();
  });

  it('a close before the token arrives never opens a socket', async () => {
    const { openNoteSocket } = await import('../src/lib/dictationSocket');
    openNoteSocket('c1', 'preview', { onFrame: vi.fn(), onFail: vi.fn() }).close();
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('preview reports the first failure once; authoritative hands every one to the engine', async () => {
    const preview = await open('preview');
    preview.ws.emitOpen();
    preview.ws.emitMessage('not json');
    preview.ws.emitMessage(
      encodeAudio({
        type: 'audio.error',
        sessionId: 'sess',
        code: 'deepgram_unavailable',
        message: 'nope',
      }),
    );
    expect(preview.onFail).toHaveBeenCalledTimes(1);
    expect(preview.onFail.mock.calls[0]![0]).toMatchObject({ kind: 'frame' });

    FakeWebSocket.instances.length = 0;
    const live = await open('authoritative');
    live.ws.emitOpen();
    live.ws.emitMessage('not json');
    live.ws.emitMessage(
      encodeAudio({
        type: 'audio.error',
        sessionId: 'sess',
        code: 'deepgram_unavailable',
        message: 'nope',
      }),
    );
    expect(live.onFail).toHaveBeenCalledTimes(2);
    expect(live.onFail.mock.calls[1]![0]).toMatchObject({
      kind: 'host',
      failure: { code: 'deepgram_unavailable', message: 'nope' },
      message: 'nope',
    });
  });

  it('a lost socket reports once with its close code, and a failed mint says so', async () => {
    const { onFail, ws } = await open('authoritative');
    ws.emitClose(4503, 'restarting');
    ws.emitError();
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail.mock.calls[0]![0]).toMatchObject({ kind: 'connection', code: 4503 });

    api.voiceToken.mockRejectedValueOnce(
      Object.assign(new Error('503'), { body: { message: 'host is away' } }),
    );
    const { openNoteSocket } = await import('../src/lib/dictationSocket');
    const failed = vi.fn();
    openNoteSocket('c1', 'preview', { onFrame: vi.fn(), onFail: failed });
    await flush();
    expect(failed).toHaveBeenCalledWith({ kind: 'mint', message: 'host is away' });
  });
});

describe('createCapture', () => {
  async function make() {
    const { createCapture, __resetDictationAudio } = await import('../src/lib/dictationCapture');
    __resetDictationAudio();
    const onFail = vi.fn();
    const capture = createCapture(onFail);
    return { capture, onFail };
  }
  const feed = (n: number): void => {
    for (let i = 0; i < n; i++) startMic.mock.calls[0]![0](new Int16Array(640));
  };

  it('attach replays what was captured, then follows live', async () => {
    const { capture } = await make();
    await capture.open();
    feed(2);
    const sink = vi.fn();
    capture.attach(sink);
    feed(1);
    expect(sink).toHaveBeenCalledTimes(3);
  });

  it('cut hands back only the audio since the last cut', async () => {
    const { capture } = await make();
    await capture.open();
    feed(2);
    expect(capture.cut()).toHaveLength(1280);
    feed(1);
    expect(capture.cut()).toHaveLength(640);
    expect(capture.cut()).toHaveLength(0);
  });

  it('clip says why there is nothing to transcribe', async () => {
    const { capture } = await make();
    await capture.open();
    expect(capture.clip()).toEqual({ kind: 'no-audio' });
    feed(2);
    expect(capture.clip()).toEqual({ kind: 'too-short', ms: 80 });
    feed(6);
    expect(capture.clip()).toBeInstanceOf(Int16Array);
  });

  it('a setup failure reaches onFail and never rejects', async () => {
    startMic.mockRejectedValueOnce(new Error('no native module'));
    const { capture, onFail } = await make();
    expect(await capture.open()).toBe(false);
    expect(onFail).toHaveBeenCalledWith('dictation setup failed: no native module');
  });

  it('stop closes an open mic once, however often it is asked', async () => {
    const { capture } = await make();
    await capture.open();
    await capture.stop(true);
    await capture.stop(false);
    expect(stopMic).toHaveBeenCalledTimes(1);
  });
});
