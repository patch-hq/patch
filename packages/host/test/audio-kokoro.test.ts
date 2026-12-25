// Kokoro mock-sidecar streaming test (group 13).

import { describe, test, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import {
  createFollowingKokoro,
  createKokoro,
  validateKokoroModel,
  type KokoroBackendKind,
} from '../src/audio/kokoro.js';
import type { TtsBackend, TtsChunk } from '../src/audio/tts.js';
import { socketWsServer, testSocketPath } from './helpers/audioSocket.js';

const KOKORO_SOCKET = testSocketPath('kokoro');

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('../src/audio/sidecarGuard.js', () => ({
  killOnHostExit: vi.fn(),
  tailOutput: () => () => '',
}));

const logger = pino({ level: 'silent' });

describe('createFollowingKokoro (the engine follows its component)', () => {
  test('refresh() swaps to the newly wanted backend at once and closes the old one', async () => {
    let wanted: KokoroBackendKind = 'off';
    const closed: KokoroBackendKind[] = [];
    const k = createFollowingKokoro({
      wanted: () => wanted,
      build: (kind) => {
        const real = createKokoro({ backend: kind, logger });
        return {
          id: 'kokoro',
          listVoices: () => real.listVoices(),
          synthesize: (...a) => real.synthesize(...a),
          openReply: (...a) => real.openReply(...a),
          isReady: () => real.isReady(),
          close: async () => {
            closed.push(kind);
          },
        } satisfies TtsBackend;
      },
    });
    expect(k.kind).toBe('off');
    await expect(k.synthesize('hello')).rejects.toThrow(/not configured/);
    expect(k.refresh()).toBeUndefined();

    wanted = 'mock'; // the component was installed
    expect(k.refresh()).toBe('mock');
    expect(closed).toEqual(['off']);
    const synth = await k.synthesize('hello');
    const chunks: TtsChunk[] = [];
    for await (const c of synth.iterator) chunks.push(c);
    expect(chunks.length).toBeGreaterThan(0);

    wanted = 'off'; // the component was removed
    expect(k.refresh()).toBe('off');
    await expect(k.synthesize('hello')).rejects.toThrow(/not configured/);
  });
});

describe('validateKokoroModel (startup gate, spec/07 § sidecar lifecycle)', () => {
  test('real backend with no resolved model path at all aborts loudly', () => {
    expect(() => validateKokoroModel({ kokoroBackend: 'real' })).toThrow(
      /no Kokoro model path resolved/,
    );
    expect(() => validateKokoroModel({ kokoroBackend: 'real', kokoroModelPath: '' })).toThrow(
      /no Kokoro model path resolved/,
    );
  });

  test('an OPERATOR-named model path that is not there aborts loudly', () => {
    expect(() =>
      validateKokoroModel(
        {
          kokoroBackend: 'real',
          kokoroModelPath: '/no/such/kokoro.onnx',
          kokoroModelPathFromEnv: true,
        },
        () => false,
      ),
    ).toThrow(/does not exist on disk/);
  });

  test('the host-local component simply not downloaded yet does NOT abort boot', () => {
    // spec/02 § Optional components: Kokoro is a ~340 MB per-host download.
    // A freshly installed host has not got it, which is the designed state —
    // the component reports `not installed` and voice is disabled until it is
    // there. Aborting here would mean no host can start on a new host at
    // all (spec/11: "installs and runs on a host carrying only an OS").
    expect(() =>
      validateKokoroModel(
        {
          kokoroBackend: 'real',
          kokoroModelPath: '/home/u/.patch/components/kokoro',
          kokoroModelPathFromEnv: false,
        },
        () => false,
      ),
    ).not.toThrow();
  });

  test('real backend with an existing model file passes', () => {
    expect(() =>
      validateKokoroModel(
        { kokoroBackend: 'real', kokoroModelPath: '/models/kokoro.onnx' },
        (p) => p === '/models/kokoro.onnx',
      ),
    ).not.toThrow();
  });
});

// --- RealKokoroBackend --------------------------------------------------
//
// These tests drive the `real` backend two ways:
//   1. External `sidecarUrl` (spawnsOwn=false) — a fake WS server stands in
//      for the Python sidecar.
//   2. No `sidecarUrl` (spawnsOwn=true) — `node:child_process.spawn` is
//      mocked so the process-lifecycle logic (spawn args, exit/error
//      handlers, respawn-on-next-request, close()) can be driven without a
//      real `uv`/Python sidecar.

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

class FakeChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill(_signal?: string): boolean {
    this.killed = true;
    return true;
  }
}

describe('RealKokoroBackend (external sidecarUrl — operator-owned process)', () => {
  test('streams PCM frames with a correct first flag, then ends; isReady() stays false', async () => {
    const server = await startWsServer((sock) => {
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (typeof msg.text === 'string') {
          for (let f = 0; f < 3; f++) {
            const buf = Buffer.alloc(2);
            buf.writeInt16LE(f + 1, 0);
            sock.send(buf, { binary: true });
          }
          sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
        }
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      // External URL — the host never spawns anything, so `ready` never
      // flips true; the operator owns the sidecar's lifecycle.
      expect(k.isReady()).toBe(false);
      const synth = await k.synthesize('hello');
      const chunks: TtsChunk[] = [];
      for await (const c of synth.iterator) chunks.push(c);
      expect(chunks).toHaveLength(3);
      expect(chunks[0]?.first).toBe(true);
      expect(chunks[1]?.first).toBe(false);
      expect(chunks[2]?.first).toBe(false);
      expect(k.isReady()).toBe(false);
    } finally {
      await k.close();
      await server.close();
    }
  });

  test('synthesize() forwards an optional voice to the sidecar JSON frame', async () => {
    let receivedMsg: Record<string, unknown> | undefined;
    const server = await startWsServer((sock) => {
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (typeof msg.text === 'string') {
          receivedMsg = msg;
          sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
        }
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const synth = await k.synthesize('speak now', 'af_sky');
      while (!(await synth.iterator.next()).done) {
        /* drain */
      }
      expect(receivedMsg).toBeDefined();
      expect(receivedMsg?.voice).toBe('af_sky');
      expect(receivedMsg?.text).toBe('speak now');
    } finally {
      await k.close();
      await server.close();
    }
  });

  test('cancel() sends an out-of-band {requestId,cancel:true} frame and the iterator terminates', async () => {
    let sawCancel: unknown;
    let onCancelReceived: (() => void) | undefined;
    const cancelReceived = new Promise<void>((resolve) => {
      onCancelReceived = resolve;
    });
    const server = await startWsServer((sock) => {
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (msg.cancel === true) {
          sawCancel = msg;
          sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
          onCancelReceived?.();
          return;
        }
        if (typeof msg.text === 'string') {
          const buf = Buffer.alloc(2);
          buf.writeInt16LE(7, 0);
          sock.send(buf, { binary: true });
          // No `end` yet — mimics a long, still-streaming utterance.
        }
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const synth = await k.synthesize('hello');
      const first = await synth.iterator.next();
      expect(first.done).toBe(false);
      await synth.cancel();
      // The iterator itself can terminate synchronously (the `cancelled` flag
      // is checked before awaiting anything new) — wait for the network
      // round-trip separately before asserting on what the sidecar received.
      const second = await synth.iterator.next();
      expect(second.done).toBe(true);
      await cancelReceived;
      expect(sawCancel).toMatchObject({ cancel: true });
      // Idempotent per the interface contract.
      await expect(synth.cancel()).resolves.toBeUndefined();
    } finally {
      await k.close();
      await server.close();
    }
  });

  test('a sidecar error frame fails the synthesis with the sidecar’s own reason', async () => {
    const server = await startWsServer((sock) => {
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (typeof msg.text === 'string') {
          sock.send(
            JSON.stringify({ requestId: msg.requestId, error: "voice 'bf_emma' not found" }),
          );
          sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
        }
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const synth = await k.synthesize('hello', 'bf_emma');
      await expect(synth.iterator.next()).rejects.toThrow(/Kokoro: voice 'bf_emma' not found/);
    } finally {
      await k.close();
      await server.close();
    }
  });

  test('a sidecar drop mid-stream (no `end` frame) fails the iterator instead of hanging or ending empty', async () => {
    const server = await startWsServer((sock) => {
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (typeof msg.text === 'string') {
          const buf = Buffer.alloc(2);
          buf.writeInt16LE(3, 0);
          sock.send(buf, { binary: true });
          setTimeout(() => sock.terminate(), 20);
        }
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const synth = await k.synthesize('hello');
      const chunks: TtsChunk[] = [];
      await expect(
        (async () => {
          for await (const c of synth.iterator) chunks.push(c);
        })(),
      ).rejects.toThrow(/connection dropped/);
      expect(chunks).toHaveLength(1);
    } finally {
      await k.close();
      await server.close();
    }
  }, 10_000);

  test('non-"end" JSON frames (e.g. progress) from the sidecar are ignored mid-stream', async () => {
    const server = await startWsServer((sock) => {
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (typeof msg.text === 'string') {
          const buf1 = Buffer.alloc(2);
          buf1.writeInt16LE(5, 0);
          sock.send(buf1, { binary: true });
          sock.send(JSON.stringify({ requestId: msg.requestId, progress: 0.5 }));
          const buf2 = Buffer.alloc(2);
          buf2.writeInt16LE(6, 0);
          sock.send(buf2, { binary: true });
          sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
        }
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      const synth = await k.synthesize('hello');
      const chunks: TtsChunk[] = [];
      for await (const c of synth.iterator) chunks.push(c);
      expect(chunks).toHaveLength(2);
    } finally {
      await k.close();
      await server.close();
    }
  });

  test('an odd-byte-length PCM frame is a protocol violation the sidecar must never send', async () => {
    // Reproduces the invariant check in the onBinary handler. A throw inside
    // a `ws` 'message' listener surfaces as an uncaughtException (verified
    // directly against the real `ws` library — it is NOT caught internally),
    // so we install a one-shot process handler to observe it rather than let
    // it crash the test worker.
    let serverSock: WebSocket | undefined;
    let onRequestReceived: (() => void) | undefined;
    const requestReceived = new Promise<void>((resolve) => {
      onRequestReceived = resolve;
    });
    const server = await startWsServer((sock) => {
      serverSock = sock;
      sock.on('message', (raw, isBinary) => {
        if (isBinary) return;
        const msg = parseJson(raw);
        if (typeof msg.text === 'string') onRequestReceived?.();
      });
    });
    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${server.port}`,
    });
    try {
      await k.synthesize('hello');
      await requestReceived;
      const errPromise = new Promise<Error>((resolve) => {
        process.once('uncaughtException', resolve);
      });
      serverSock!.send(Buffer.alloc(3), { binary: true }); // 3 bytes: odd length.
      const err = await errPromise;
      expect(err.message).toMatch(/pcm16 frame has odd byte length/);
    } finally {
      await k.close();
      await server.close();
    }
  });

  test('decodes many compressed PCM frames, whatever byte offset the ws layer hands them at', async () => {
    // permessage-deflate hands inflated frames over as slices of Node's shared buffer pool, which can
    // land at an odd byteOffset; a decode that views them as Int16 in place throws there.
    const wss = new WebSocketServer({
      port: 0,
      perMessageDeflate: true,
    });
    const port = await new Promise<number>((resolve) => {
      wss.on('listening', () => resolve((wss.address() as AddressInfo).port));
    });

    const FRAME_COUNT = 500;
    const SAMPLES_PER_FRAME = 240; // 10ms @ 24kHz
    wss.on('connection', (sock: WebSocket) => {
      sock.on('message', (raw: Buffer | string, isBinary: boolean) => {
        if (isBinary) return;
        const msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) as {
          requestId?: string;
          text?: string;
        };
        if (typeof msg.text !== 'string') return;
        for (let f = 0; f < FRAME_COUNT; f++) {
          const buf = Buffer.alloc(SAMPLES_PER_FRAME * 2);
          for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
            buf.writeInt16LE(((f + i) % 1000) - 500, i * 2);
          }
          sock.send(buf, { binary: true, compress: true });
        }
        sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
      });
    });

    const k = createKokoro({
      backend: 'real',
      logger,
      sidecarUrl: `ws://127.0.0.1:${port}`,
    });
    try {
      const synth = await k.synthesize('hello world');
      let count = 0;
      let totalSamples = 0;
      for await (const c of synth.iterator) {
        expect(c.pcm).toBeInstanceOf(Int16Array);
        expect(c.pcm.length).toBe(SAMPLES_PER_FRAME);
        if (count === 0) expect(c.first).toBe(true);
        else expect(c.first).toBe(false);
        count++;
        totalSamples += c.pcm.length;
      }
      expect(count).toBe(FRAME_COUNT);
      expect(totalSamples).toBe(FRAME_COUNT * SAMPLES_PER_FRAME);
    } finally {
      await k.close();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 20000);
});

describe('RealKokoroBackend (spawned sidecar — host-owned process)', () => {
  beforeEach(() => {
    vi.mocked(spawn).mockReset();
  });

  test('spawns `uv run` with the expected env/cwd, and isReady() flips true', async () => {
    const fakeProc = new FakeChildProcess();
    vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess);
    const k = createKokoro({
      backend: 'real',
      sidecarSocket: KOKORO_SOCKET,
      logger,
      modelPath: '/models/kokoro.onnx',
      sidecarCwd: '/opt/kokoro-sidecar',
    });
    try {
      expect(k.isReady()).toBe(false);
      await k.synthesize('hello');
      expect(k.isReady()).toBe(true);
      expect(spawn).toHaveBeenCalledWith(
        'uv',
        ['run', '--no-sync', 'python', '-m', 'patch_kokoro_sidecar'],
        expect.objectContaining({
          env: expect.objectContaining({
            KOKORO_MODEL_PATH: '/models/kokoro.onnx',
            KOKORO_SIDECAR_SOCKET: KOKORO_SOCKET,
            PATCH_SIDECAR_EXIT_ON_STDIN_EOF: '1',
          }),
          cwd: '/opt/kokoro-sidecar',
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      );
    } finally {
      await k.close();
    }
  });

  test('a second synthesize() call reuses the already-spawned (not-yet-killed) process', async () => {
    const fakeProc = new FakeChildProcess();
    vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess);
    const k = createKokoro({
      backend: 'real',
      sidecarSocket: KOKORO_SOCKET,
      logger,
      modelPath: '/models/kokoro.onnx',
    });
    try {
      await k.synthesize('one');
      await k.synthesize('two');
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      await k.close();
    }
  });

  test('proc "exit" flips isReady() back to false and clears the process (next call respawns)', async () => {
    const fakeProc1 = new FakeChildProcess();
    const fakeProc2 = new FakeChildProcess();
    vi.mocked(spawn)
      .mockReturnValueOnce(fakeProc1 as unknown as ChildProcess)
      .mockReturnValueOnce(fakeProc2 as unknown as ChildProcess);
    const k = createKokoro({
      backend: 'real',
      sidecarSocket: KOKORO_SOCKET,
      logger,
      modelPath: '/models/kokoro.onnx',
    });
    try {
      await k.synthesize('hello');
      expect(k.isReady()).toBe(true);
      fakeProc1.emit('exit', 1, null);
      expect(k.isReady()).toBe(false);
      await k.synthesize('hello again');
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(k.isReady()).toBe(true);
    } finally {
      await k.close();
    }
  });

  test('a sidecar that exits before answering fails the synthesis with why it died', async () => {
    const fakeProc = new FakeChildProcess();
    vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess);
    // Nothing listens on this socket: the request would wait for a connection that never comes.
    const k = createKokoro({
      backend: 'real',
      sidecarSocket: KOKORO_SOCKET,
      logger,
      modelPath: '/models/kokoro',
    });
    try {
      const synth = await k.synthesize('hello');
      const pending = synth.iterator.next();
      fakeProc.stderr.emit('data', Buffer.from('ModuleNotFoundError: No module named kokoro\n'));
      fakeProc.emit('exit', 1, null);
      await expect(pending).rejects.toThrow(
        /Kokoro sidecar exited \(code 1\).*No module named kokoro/s,
      );
    } finally {
      await k.close();
    }
  });

  test('close() kills a live spawned process', async () => {
    const fakeProc = new FakeChildProcess();
    vi.mocked(spawn).mockReturnValue(fakeProc as unknown as ChildProcess);
    const k = createKokoro({
      backend: 'real',
      sidecarSocket: KOKORO_SOCKET,
      logger,
      modelPath: '/models/kokoro.onnx',
    });
    await k.synthesize('hello');
    await k.close();
    expect(fakeProc.killed).toBe(true);
  });

  test('full round-trip over the spawned sidecar’s private socket', async () => {
    const fakeProc = new FakeChildProcess();
    let server: Awaited<ReturnType<typeof socketWsServer>> | undefined;
    const listening: Promise<unknown>[] = [];
    // The fake sidecar comes up when it is spawned: the host clears the socket before that.
    vi.mocked(spawn).mockImplementation(() => {
      listening.push(
        socketWsServer(KOKORO_SOCKET, (sock) => {
          sock.on('message', (raw, isBinary) => {
            if (isBinary) return;
            const msg = parseJson(raw);
            if (typeof msg.text === 'string') {
              const buf = Buffer.alloc(2);
              buf.writeInt16LE(9, 0);
              sock.send(buf, { binary: true });
              sock.send(JSON.stringify({ requestId: msg.requestId, end: true }));
            }
          });
        }).then((up) => (server = up)),
      );
      return fakeProc as unknown as ChildProcess;
    });
    const k = createKokoro({
      backend: 'real',
      sidecarSocket: KOKORO_SOCKET,
      logger,
      modelPath: '/models/kokoro.onnx',
    });
    try {
      const synth = await k.synthesize('hello');
      const chunks: TtsChunk[] = [];
      for await (const c of synth.iterator) chunks.push(c);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]?.first).toBe(true);
    } finally {
      await k.close();
      await Promise.all(listening);
      await server?.close();
    }
  });
});
