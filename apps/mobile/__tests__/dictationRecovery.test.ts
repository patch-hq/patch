// Nothing said is lost on a bad connection (spec/07 § Dictation engines, spec/12). A fake host
// stands in for the provider and the audio is marker audio: word k is 0.4 s of samples all equal to
// k + 1, so what the transcribe route was given — and how many seconds of it — can be read back.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { encodeAudio } from '@patch/wire/audio';
import * as FileSystem from 'expo-file-system';

const voiceTranscribeMock = vi.fn();
vi.mock('../src/api/rest', () => ({
  api: {
    me: vi.fn(async () => ({ account: { accountId: 'a' }, surface: { surfaceId: 's' } })),
    voiceToken: vi.fn(async () => ({
      token: 't',
      sessionId: 'sess-1',
      audioUrl: '/audio/sess-1',
      expiresAt: 0,
    })),
    voiceTranscribe: voiceTranscribeMock,
  },
}));

let micOnFrame: ((pcm: Int16Array) => void) | undefined;
vi.mock('../src/lib/voiceMic', () => ({
  startMicCapture: vi.fn(async (onFrame: (pcm: Int16Array) => void) => {
    micOnFrame = onFrame;
  }),
  stopMicCapture: vi.fn(async () => undefined),
}));

const WORD = 6400;
const flush = async (n = 40): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

let fed = 0;
function speak(seconds: number): void {
  const frames = (seconds * 16000) / 640;
  for (let i = 0; i < frames; i++) {
    const pcm = new Int16Array(640);
    for (let j = 0; j < 640; j++) pcm[j] = Math.floor((fed + j) / WORD) + 1;
    fed += 640;
    micOnFrame!(pcm);
  }
}
const words = (n: number): string => Array.from({ length: n }, (_, k) => `w${k + 1}`).join(' ');

let readSeconds = 0;
beforeEach(() => {
  installFakeWebSocket();
  vi.clearAllMocks();
  fed = 0;
  readSeconds = 0;
  voiceTranscribeMock.mockImplementation(async (a: { source: { uri: string } }) => {
    const b64 = await FileSystem.readAsStringAsync(a.source.uri);
    const bytes = Buffer.from(b64, 'base64');
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.length - 44) / 2);
    readSeconds += pcm.length / 16000;
    const out: string[] = [];
    for (let i = 0; i < pcm.length; i += WORD) out.push(`w${pcm[i]}`);
    return { ok: true, transcript: out.join(' ') };
  });
});
afterEach(() => restoreWebSocket());

const textOf = (o: { kind: string; text?: string }): string | undefined => o.text;

async function begin(host: 'whole' | 'slow-error' | 'slow-truncated') {
  const { startDictation } = await import('../src/lib/dictation');
  const onLiveLost = vi.fn();
  const handle = startDictation('c1', vi.fn(), vi.fn(), vi.fn(), { engine: 'stream', onLiveLost });
  await flush();
  const ws = FakeWebSocket.instances[0]!;
  const answer = (sock: FakeWebSocket): void => {
    const send = sock.send.getMockImplementation()!;
    sock.send.mockImplementation((d: unknown) => {
      send(d);
      if (typeof d !== 'string' || !d.includes('audio.dictation_finish')) return;
      if (host === 'slow-error')
        sock.emitMessage(
          encodeAudio({
            type: 'audio.error',
            code: 'deepgram_unavailable',
            message: 'Live dictation did not finish: the words cover only part of what was said.',
            sessionId: 'sess-1',
          }),
        );
      else
        sock.emitMessage(
          encodeAudio({
            type: 'audio.transcript_final',
            sessionId: 'sess-1',
            text: host === 'whole' ? words(Math.floor(fed / WORD)) : words(100),
          }),
        );
    });
  };
  answer(ws);
  ws.emitOpen();
  return { handle, ws, onLiveLost, answer };
}

describe('a recording survives a bad connection', () => {
  it('the incident: 90 s, the link drops at 35 s, the host is slow on return — every word lands once, in order', async () => {
    const { handle, ws, onLiveLost } = await begin('slow-truncated');
    speak(35);
    ws.emitClose(1006, 'link lost');
    speak(55);
    const out = await handle.finish(true);
    expect(textOf(out)).toBe(words(225));
    expect(onLiveLost).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(readSeconds).toBe(90);
  });

  it('several drops say it once and read the recording once', async () => {
    const { handle, ws, onLiveLost } = await begin('slow-truncated');
    speak(20);
    ws.emitClose(1006, 'link lost');
    speak(15);
    ws.emitError();
    ws.emitClose(1006, 'link lost');
    speak(40);
    ws.emitClose(4503, 'restarting');
    const out = await handle.finish(true);
    expect(textOf(out)).toBe(words(188));
    expect(onLiveLost).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(readSeconds).toBe(75);
  });

  it('Send pressed during the drop waits for the whole recording, not the cut-off live words', async () => {
    const { handle, ws } = await begin('slow-truncated');
    speak(40);
    ws.emitClose(1006, 'link lost');
    const out = await handle.finish(true);
    expect(textOf(out)).toBe(words(100));
    expect(readSeconds).toBe(40);
  });

  it('still offline at the end: the recording is kept, and reading it later lands each word once', async () => {
    const { handle, ws } = await begin('slow-truncated');
    speak(30);
    ws.emitClose(1006, 'link lost');
    voiceTranscribeMock.mockRejectedValueOnce(new Error('offline'));
    const out = await handle.finish(true);
    expect(out.kind).toBe('failed');
    if (out.kind !== 'failed') return;
    const { transcribeReading } = await import('../src/lib/dictation');
    expect(await transcribeReading(out.reading)).toBe(words(75));
    expect(await transcribeReading(out.reading)).toBe(words(75));
    expect(readSeconds).toBe(30);
  });

  it('a slow provider with no drop: the host says it did not cover everything and the recording is read', async () => {
    const { handle, onLiveLost } = await begin('slow-error');
    speak(60);
    const out = await handle.finish(true);
    expect(textOf(out)).toBe(words(150));
    expect(onLiveLost).not.toHaveBeenCalled();
    expect(readSeconds).toBe(60);
  });

  it('a normal dictation is not read twice', async () => {
    const { handle } = await begin('whole');
    speak(60);
    const out = await handle.finish(true);
    expect(textOf(out)).toBe(words(150));
    expect(voiceTranscribeMock).not.toHaveBeenCalled();
    expect(readSeconds).toBe(0);
  });
});
