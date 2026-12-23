// Whisper backend pluggability + Groq path test (group 13).

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';
import type { Logger } from 'pino';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import {
  createWhisper,
  GroqWhisperBackend,
  LocalWhisperBackend,
  pcm16ToWav,
  validateWhisperCredentials,
  UnsupportedClipFormatError,
} from '../src/audio/whisper.js';
import { socketWsServer, testSocketPath } from './helpers/audioSocket.js';

const WHISPER_SOCKET = testSocketPath('whisper');

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('../src/audio/sidecarGuard.js', () => ({
  killOnHostExit: vi.fn(),
  tailOutput: () => () => '',
  waitForSidecar: vi.fn(async () => undefined),
}));

const logger = pino({ level: 'silent' });

describe('createWhisper', () => {
  test('mock backend echoes a deterministic transcript; close() is a no-op', async () => {
    const w = createWhisper({ backend: 'mock', logger });
    const out = await w.transcribe(new Int16Array(16000)); // 1 sec
    expect(out).toMatch(/\[mock-transcript 1000ms\]/);
    await expect(w.close()).resolves.toBeUndefined();
  });

  test('groq partials are paced across the minute, so the live preview does not freeze after ~12 s', async () => {
    let t = 0;
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          text: 'hi',
          segments: [{ text: 'hi', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
        { status: 200 },
      )) as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
      nowMs: () => t,
    });
    const pcm = new Int16Array(16000);
    let admitted = 0;
    let lastAdmittedAt = 0;
    // One attempt a second for 40 s of dictation.
    for (t = 0; t < 40_000; t += 1000) {
      try {
        await w.transcribe(pcm, { priority: 'partial' });
        admitted++;
        lastAdmittedAt = t;
      } catch (err) {
        expect((err as Error).name).toBe('PartialBudgetExhaustedError');
      }
    }
    expect(admitted).toBeLessThanOrEqual(12);
    // Still being admitted late on, not exhausted in the first 12 s.
    expect(lastAdmittedAt).toBeGreaterThan(30_000);
    // A final is never refused by the partial pacing.
    await expect(w.transcribe(pcm)).resolves.toBe('hi');
  });

  test('groq clip retries share one deadline: 429 then a stall fails inside the budget', async () => {
    let calls = 0;
    const fakeFetch = (async (_url: string | URL, init?: RequestInit) => {
      calls++;
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      // Stall until the attempt's signal aborts.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }) as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
      clipDeadlineMs: 300,
      requestTimeoutMs: 60_000,
    });
    const started = Date.now();
    await expect(w.transcribeClip(Buffer.from('x'), 'm4a')).rejects.toThrow(
      /exceeded its 300ms budget/,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls).toBe(2);
  });

  test('groq backend lazy-fails when GROQ_API_KEY is missing (undefined or empty string)', async () => {
    const w = createWhisper({ backend: 'groq', logger });
    await expect(w.transcribe(new Int16Array(160))).rejects.toThrow(/account has no Groq key/);
    const wEmpty = createWhisper({ backend: 'groq', logger, groqApiKey: '' });
    await expect(wEmpty.transcribe(new Int16Array(160))).rejects.toThrow(/account has no Groq key/);
  });

  test('groq clip waits out a 429 and retries instead of dropping the clip (meeting audio)', async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      if (calls < 3) {
        return new Response('Please try again in 0s', {
          status: 429,
          headers: { 'retry-after': '0' },
        });
      }
      return new Response(
        JSON.stringify({
          text: 'made it',
          segments: [{ text: 'made it', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    expect(await w.transcribeClip(Buffer.from('clip'), 'wav')).toBe('made it');
    expect(calls).toBe(3);
  });

  test('groq clip still fails loudly when 429 persists', async () => {
    const fakeFetch = (async () =>
      new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': '0' },
      })) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    await expect(w.transcribeClip(Buffer.from('x'), 'wav')).rejects.toThrow(
      /groq whisper 429: rate limited/,
    );
  });

  test('groq backend falls back to the global fetch when no fetchImpl is given', async () => {
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            text: 'from global fetch',
            segments: [{ text: 'from global fetch', no_speech_prob: 0.01, avg_logprob: -0.2 }],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fakeFetch);
    try {
      const w = new GroqWhisperBackend({ backend: 'groq', logger, groqApiKey: 'gsk_test' });
      const out = await w.transcribe(new Int16Array(160));
      expect(out).toBe('from global fetch');
      expect(fakeFetch).toHaveBeenCalledTimes(1);
      await w.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('groq backend POSTs to the Groq endpoint with bearer auth', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({
          text: '  hi from groq  ',
          segments: [{ text: '  hi from groq  ', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }) as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    const out = await w.transcribe(new Int16Array(160));
    expect(out).toBe('hi from groq');
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('expected one fetch call');
    expect(call.url).toContain('groq.com');
    const headers = call.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer gsk_test');
    expect(call.init.body).toBeInstanceOf(FormData);
  });

  test('groq backend sends the model chosen in Settings, and the default when cleared', async () => {
    const models: unknown[] = [];
    const fakeFetch = (async (_url: string | URL, init?: RequestInit) => {
      models.push((init?.body as FormData).get('model'));
      return new Response(
        JSON.stringify({
          text: 'x',
          segments: [{ text: 'x', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    w.useModel('whisper-large-v3');
    await w.transcribe(new Int16Array(160));
    w.useModel('');
    await w.transcribe(new Int16Array(160));
    expect(models).toEqual(['whisper-large-v3', 'whisper-large-v3-turbo']);
  });

  test('local backend refuses a Settings model it cannot load, loudly', async () => {
    const w = createWhisper({
      backend: 'local',
      localSidecarSocket: WHISPER_SOCKET,
      logger,
      localModelPath: '/tmp',
    });
    w.useModel?.('/no/such/whisper-model');
    await expect(w.transcribe(new Int16Array(160))).rejects.toThrow(/does not exist/);
  });

  test('local backend lazy-fails when neither sidecar URL nor model path is set', async () => {
    const w = createWhisper({ backend: 'local', localSidecarSocket: WHISPER_SOCKET, logger });
    // With no URL the host would spawn the sidecar — but that needs a model
    // path. Absent both, transcribe() must fail loudly (NO FALLBACKS).
    await expect(w.transcribe(new Int16Array(160))).rejects.toThrow(/WHISPER_MODEL_PATH/);
  });

  test('groq backend surfaces a non-ok HTTP response as a typed error', async () => {
    const fakeFetch = (async () =>
      new Response('rate limited', { status: 429 })) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    await expect(w.transcribe(new Int16Array(160))).rejects.toThrow(
      /groq whisper 429: rate limited/,
    );
  });

  test('groq backend throws when the response is missing .text', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ notText: 'oops' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    await expect(w.transcribe(new Int16Array(160))).rejects.toThrow(/response missing \.text/);
  });
});

// spec/07 § End-to-end voice transport — the uploaded voice-note clip path.
describe('WhisperBackend.transcribeClip (voice-note upload)', () => {
  test('mock backend returns a deterministic per-clip transcript', async () => {
    const w = createWhisper({ backend: 'mock', logger });
    const out = await w.transcribeClip(Buffer.from('abcde'), 'm4a');
    expect(out).toBe('[mock-clip m4a 5b]');
  });

  test('groq backend POSTs the m4a clip AS-IS (no PCM→WAV re-encode)', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({
          text: '  buy oat milk  ',
          segments: [{ text: '  buy oat milk  ', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }) as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    const clip = Buffer.from('fake-m4a-bytes');
    const out = await w.transcribeClip(clip, 'm4a');
    expect(out).toBe('buy oat milk');
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('expected one fetch call');
    expect(call.url).toContain('groq.com');
    const headers = call.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer gsk_test');
    const form = call.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    // The uploaded file is the raw clip, not a WAV re-encode.
    const file = form.get('file') as Blob;
    expect(file.type).toBe('audio/mp4');
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.equals(clip)).toBe(true);
  });

  test('groq backend lazy-fails when GROQ_API_KEY is missing (undefined or empty string)', async () => {
    const w = createWhisper({ backend: 'groq', logger });
    await expect(w.transcribeClip(Buffer.from('x'), 'm4a')).rejects.toThrow(
      /account has no Groq key/,
    );
    const wEmpty = createWhisper({ backend: 'groq', logger, groqApiKey: '' });
    await expect(wEmpty.transcribeClip(Buffer.from('x'), 'm4a')).rejects.toThrow(
      /account has no Groq key/,
    );
  });

  test('groq backend falls back to the global fetch when no fetchImpl is given', async () => {
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            text: 'from global fetch',
            segments: [{ text: 'from global fetch', no_speech_prob: 0.01, avg_logprob: -0.2 }],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fakeFetch);
    try {
      const w = new GroqWhisperBackend({ backend: 'groq', logger, groqApiKey: 'gsk_test' });
      const out = await w.transcribeClip(Buffer.from('clip'), 'wav');
      expect(out).toBe('from global fetch');
      expect(fakeFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('local backend refuses an m4a clip with UnsupportedClipFormatError (DOCUMENTED LIMITATION)', async () => {
    const w = createWhisper({ backend: 'local', logger, localSidecarUrl: 'ws://127.0.0.1:1' });
    await expect(w.transcribeClip(Buffer.from('x'), 'm4a')).rejects.toBeInstanceOf(
      UnsupportedClipFormatError,
    );
    await expect(w.transcribeClip(Buffer.from('x'), 'm4a')).rejects.toThrow(/PCM16 samples only/);
  });

  test('groq backend surfaces a non-ok HTTP response as a typed error', async () => {
    const fakeFetch = (async () =>
      new Response('bad request', { status: 400 })) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    await expect(w.transcribeClip(Buffer.from('x'), 'wav')).rejects.toThrow(
      /groq whisper 400: bad request/,
    );
  });

  test('groq backend throws when the response is missing .text', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    await expect(w.transcribeClip(Buffer.from('x'), 'wav')).rejects.toThrow(
      /response missing \.text/,
    );
  });
});

// --- LocalWhisperBackend --------------------------------------------------
//
// Mirrors the RealKokoroBackend test approach in audio-kokoro.test.ts: an
// external `localSidecarUrl` (spawnsOwn=false) is driven with a fake WS
// server matching the faster-whisper wire protocol; the spawned-sidecar path
// (spawnsOwn=true) mocks `node:child_process.spawn` so the process-lifecycle
// logic can be exercised without a real `uv`/Python sidecar.

async function startWsServer(
  onConnection: (sock: WebSocket) => void,
  port = 0,
): Promise<{ port: number; close(): Promise<void> }> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  const actualPort = await new Promise<number>((resolve) => {
    wss.on('listening', () => resolve((wss.address() as AddressInfo).port));
  });
  wss.on('connection', onConnection);
  return {
    port: actualPort,
    close: () => new Promise<void>((resolve) => wss.close(() => resolve())),
  };
}

function parseJson(raw: Buffer | string): Record<string, unknown> {
  return JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) as Record<
    string,
    unknown
  >;
}

function fakeLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
  } as unknown as Logger;
}

class FakeChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill(_signal?: string): boolean {
    this.killed = true;
    return true;
  }
}

describe('LocalWhisperBackend (external localSidecarUrl — operator-owned process)', () => {
  test('transcribe() round-trips {requestId,samples}+binary PCM -> {requestId,text}, then trims', async () => {
    let receivedSamples: unknown;
    let receivedBinaryLength = -1;
    const server = await startWsServer((sock) => {
      sock.on('message', (raw: Buffer, isBinary: boolean) => {
        if (isBinary) {
          receivedBinaryLength = raw.byteLength;
          return;
        }
        const msg = parseJson(raw);
        receivedSamples = msg.samples;
        sock.send(JSON.stringify({ requestId: msg.requestId, text: '  hello there  ' }));
      });
    });
    const w = createWhisper({
      backend: 'local',
      logger,
      localSidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const pcm = new Int16Array([1, -2, 3, -4]);
      const out = await w.transcribe(pcm);
      expect(out).toBe('hello there');
      expect(receivedSamples).toBe(4);
      expect(receivedBinaryLength).toBe(8);
    } finally {
      await w.close();
      await server.close();
    }
  });

  test('transcribeVoices() sends the diarise session with the WAV samples and returns voiced segments', async () => {
    let sent: Record<string, unknown> = {};
    let binaryLength = -1;
    const server = await startWsServer((sock) => {
      sock.on('message', (raw: Buffer, isBinary: boolean) => {
        if (isBinary) {
          binaryLength = raw.byteLength;
          return;
        }
        sent = parseJson(raw);
        sock.send(
          JSON.stringify({
            requestId: sent.requestId,
            text: 'a b',
            segments: [
              { start: 0, end: 1, text: 'a', voice: 1 },
              { start: 1, end: 2, text: 'b', voice: 2 },
            ],
          }),
        );
      });
    });
    const w = new LocalWhisperBackend({
      backend: 'local',
      logger,
      localSidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const wav = pcm16ToWav(new Int16Array([1, 2, 3, 4]), 16000);
      const out = await w.transcribeVoices('chat:1', wav);
      expect(out).toEqual([
        { text: 'a', voice: 1 },
        { text: 'b', voice: 2 },
      ]);
      expect(sent.diarise).toBe('chat:1');
      expect(sent.samples).toBe(4);
      expect(binaryLength).toBe(8);
    } finally {
      await w.close();
      await server.close();
    }
  });

  test('transcribeVoices() surfaces a sidecar error and a missing .segments', async () => {
    const server = await startWsServer((sock) => {
      sock.on('message', (raw: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        sock.send(JSON.stringify({ requestId: msg.requestId, text: 'x' }));
      });
    });
    const w = new LocalWhisperBackend({
      backend: 'local',
      logger,
      localSidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const wav = pcm16ToWav(new Int16Array([1, 2]), 16000);
      await expect(w.transcribeVoices('s', wav)).rejects.toThrow(/missing \.segments/);
      await expect(w.transcribeVoices('s', Buffer.from('nope'))).rejects.toThrow(/not a WAV/);
    } finally {
      await w.close();
      await server.close();
    }
  });

  test('transcribe() rejects when the sidecar response is missing .text', async () => {
    const server = await startWsServer((sock) => {
      sock.on('message', (raw: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        sock.send(JSON.stringify({ requestId: msg.requestId, notText: 'oops' }));
      });
    });
    const w = createWhisper({
      backend: 'local',
      logger,
      localSidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      await expect(w.transcribe(new Int16Array([1, 2]))).rejects.toThrow(/missing \.text/);
    } finally {
      await w.close();
      await server.close();
    }
  });

  test('resolvedUrl() uses the given localSidecarUrl verbatim; getClient() memoizes across calls', async () => {
    let connections = 0;
    const server = await startWsServer((sock) => {
      connections++;
      sock.on('message', (raw: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        sock.send(JSON.stringify({ requestId: msg.requestId, text: 'ok' }));
      });
    });
    const w = createWhisper({
      backend: 'local',
      logger,
      localSidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      await w.transcribe(new Int16Array([1, 2]));
      await w.transcribe(new Int16Array([3, 4]));
      expect(connections).toBe(1);
    } finally {
      await w.close();
      await server.close();
    }
  });
});

describe('LocalWhisperBackend (spawned sidecar — host-owned process)', () => {
  beforeEach(() => {
    vi.mocked(spawn).mockReset();
  });

  test('a second transcribe() call reuses the already-spawned (not-yet-killed) process', async () => {
    const fakeProc = new FakeChildProcess();
    let server: Awaited<ReturnType<typeof socketWsServer>> | undefined;
    const listening: Promise<unknown>[] = [];
    // The fake sidecar comes up when it is spawned: the host clears the socket before that.
    vi.mocked(spawn).mockImplementation(() => {
      listening.push(
        socketWsServer(WHISPER_SOCKET, (sock) => {
          sock.on('message', (raw: Buffer, isBinary: boolean) => {
            if (isBinary) return;
            const msg = parseJson(raw);
            sock.send(JSON.stringify({ requestId: msg.requestId, text: 'ok' }));
          });
        }).then((up) => (server = up)),
      );
      return fakeProc as unknown as ChildProcess;
    });
    const w = createWhisper({
      backend: 'local',
      localSidecarSocket: WHISPER_SOCKET,
      logger,
      localModelPath: '/models/whisper',
      localSidecarCwd: '/opt/whisper-sidecar',
    });
    try {
      const out1 = await w.transcribe(new Int16Array([1, 2]));
      const out2 = await w.transcribe(new Int16Array([3, 4]));
      expect(out1).toBe('ok');
      expect(out2).toBe('ok');
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenCalledWith(
        'uv',
        ['run', '--no-sync', 'python', '-m', 'patch_whisper_sidecar'],
        expect.objectContaining({
          env: expect.objectContaining({
            WHISPER_MODEL_PATH: '/models/whisper',
            WHISPER_SIDECAR_SOCKET: WHISPER_SOCKET,
            PATCH_SIDECAR_EXIT_ON_STDIN_EOF: '1',
          }),
          cwd: '/opt/whisper-sidecar',
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      );
    } finally {
      await w.close();
      await Promise.all(listening);
      await server?.close();
    }
  });

  test('proc "exit" clears the process (a later transcribe() call respawns)', async () => {
    const fakeProc1 = new FakeChildProcess();
    const fakeProc2 = new FakeChildProcess();
    vi.mocked(spawn)
      .mockReturnValueOnce(fakeProc1 as unknown as ChildProcess)
      .mockReturnValueOnce(fakeProc2 as unknown as ChildProcess);
    const log = fakeLogger();
    const w = new LocalWhisperBackend({
      backend: 'local',
      localSidecarSocket: WHISPER_SOCKET,
      logger: log,
      localModelPath: '/m',
    });
    try {
      // transcribe() will try to connect to its socket with
      // nothing listening — fine, we only care about the spawn bookkeeping,
      // not the network round trip, in this test.
      void w.transcribe(new Int16Array([1])).catch(() => undefined);
      await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
      fakeProc1.emit('exit', 1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ code: 1 }),
        expect.stringMatching(/exited; will respawn/),
      );
      void w.transcribe(new Int16Array([1])).catch(() => undefined);
      await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
    } finally {
      await w.close();
    }
  });

  test('proc "error" is logged (spawn error)', async () => {
    const fakeProc = new FakeChildProcess();
    vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess);
    const log = fakeLogger();
    const w = new LocalWhisperBackend({
      backend: 'local',
      localSidecarSocket: WHISPER_SOCKET,
      logger: log,
      localModelPath: '/m',
    });
    try {
      void w.transcribe(new Int16Array([1])).catch(() => undefined);
      await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
      fakeProc.emit('error', new Error('spawn ENOENT'));
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: 'spawn ENOENT' }),
        expect.stringMatching(/spawn error/),
      );
    } finally {
      await w.close();
    }
  });

  test('close() kills a live spawned process, but skips an already-killed one', async () => {
    const fakeProc = new FakeChildProcess();
    vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess);
    const w = new LocalWhisperBackend({
      backend: 'local',
      localSidecarSocket: WHISPER_SOCKET,
      logger,
      localModelPath: '/m',
    });
    void w.transcribe(new Int16Array([1])).catch(() => undefined);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    await w.close();
    expect(fakeProc.killed).toBe(true);
    const killSpy = vi.spyOn(fakeProc, 'kill');
    await w.close(); // second close(): proc already killed, must not re-kill.
    expect(killSpy).not.toHaveBeenCalled();
  });
});

describe('validateWhisperCredentials (group H1: eager startup abort)', () => {
  test('a hosted backend does not need a key at startup: the account’s key arrives after boot', () => {
    expect(() => validateWhisperCredentials({ whisperBackend: 'groq' })).not.toThrow();
    expect(() => validateWhisperCredentials({ whisperBackend: 'elevenlabs' })).not.toThrow();
  });

  test('local backend with neither URL nor model path aborts at startup', () => {
    expect(() => validateWhisperCredentials({ whisperBackend: 'local' })).toThrowError(
      /speech setting is local.*WHISPER_LOCAL_SIDECAR_URL.*WHISPER_MODEL_PATH/s,
    );
  });

  test('local backend with a sidecar URL passes', () => {
    expect(() =>
      validateWhisperCredentials({
        whisperBackend: 'local',
        whisperLocalSidecarUrl: 'ws://127.0.0.1:1',
      }),
    ).not.toThrow();
  });

  test('local backend with a non-existent model path aborts (NO SILENT FALLBACK)', () => {
    expect(() =>
      validateWhisperCredentials({
        whisperBackend: 'local',
        whisperModelPath: '/no/such/whisper/model',
      }),
    ).toThrowError(/does not exist on disk/);
  });

  test('local backend with a real model dir (spawned sidecar) passes', () => {
    const model = join(__dirname, '..', '..', '..', 'models', 'whisper', 'medium.en');
    if (!existsSync(model)) return; // model only present in the build env
    expect(() =>
      validateWhisperCredentials({ whisperBackend: 'local', whisperModelPath: model }),
    ).not.toThrow();
  });

  test('mock backend needs no credential', () => {
    expect(() => validateWhisperCredentials({ whisperBackend: 'mock' })).not.toThrow();
  });
});

describe('pcm16ToWav', () => {
  test('emits a 44-byte RIFF header + correct data length', () => {
    const pcm = new Int16Array(160);
    const wav = pcm16ToWav(pcm, 16000);
    expect(wav.length).toBe(44 + 320);
    expect(wav.subarray(0, 4).toString('utf8')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('utf8')).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(16000); // sample rate
    expect(wav.readUInt16LE(22)).toBe(1); // channels
    expect(wav.readUInt16LE(34)).toBe(16); // bps
  });
});

describe('transcription prompt (meeting vocabulary)', () => {
  test('groq sends the prompt with a clip and with streamed audio, and none when absent', async () => {
    const forms: FormData[] = [];
    const fakeFetch = (async (_u: string, init: RequestInit) => {
      forms.push(init.body as FormData);
      return new Response(
        JSON.stringify({
          text: 'ok',
          segments: [{ text: 'ok', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'gsk_test',
      fetchImpl: fakeFetch,
    });
    await w.transcribeClip(Buffer.from('c'), 'wav', { prompt: 'Terms: WECA.' });
    await w.transcribe(new Int16Array([1, 2]), { prompt: 'Terms: CRSTS.' });
    await w.transcribeClip(Buffer.from('c'), 'wav');
    expect(forms.map((f) => f.get('prompt'))).toEqual(['Terms: WECA.', 'Terms: CRSTS.', null]);
  });

  test('local backend unwraps a wav clip and sends the prompt in the request envelope', async () => {
    const seen: Record<string, unknown>[] = [];
    let binary = 0;
    const server = await startWsServer((sock) => {
      sock.on('message', (raw: Buffer, isBinary: boolean) => {
        if (isBinary) {
          binary = raw.byteLength;
          return;
        }
        const msg = parseJson(raw);
        seen.push(msg);
        sock.send(JSON.stringify({ requestId: msg.requestId, text: 'ok' }));
      });
    });
    const w = createWhisper({
      backend: 'local',
      logger,
      localSidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const wav = pcm16ToWav(new Int16Array([5, 6, 7]), 16000);
      expect(await w.transcribeClip(wav, 'wav', { prompt: 'Participants: Priya Shah.' })).toBe(
        'ok',
      );
      expect(seen[0]?.samples).toBe(3);
      expect(seen[0]?.prompt).toBe('Participants: Priya Shah.');
      expect(binary).toBe(6);
      await w.transcribeClip(wav, 'wav');
      expect(seen[1]).not.toHaveProperty('prompt');
    } finally {
      await w.close();
      await server.close();
    }
  });
});
