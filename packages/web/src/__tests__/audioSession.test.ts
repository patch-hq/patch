// G5 — surface side of the voice audio plane (lib/audioSession.ts). Verifies
// the real handshake (mint token → open WSS → session_start frame), mic→PCM16
// streaming, TTS playback, and the transcript / barge-in / error dispatch —
// all with injected fakes (no real WSS, getUserMedia, or AudioContext).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  openAudioSession,
  hasVoiceCredential,
  type AudioSessionCallbacks,
} from '../lib/audioSession.js';
import { clearCredential, saveCredential } from '../lib/credential.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';

// --- fakes -----------------------------------------------------------------

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  OPEN = 1;
  readyState = 0;
  binaryType = 'blob';
  sent: Array<string | ArrayBuffer> = [];
  private listeners: Record<string, Array<(e: unknown) => void>> = {};
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type: string, cb: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(cb);
  }
  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }
  emit(type: string, e: unknown): void {
    for (const cb of this.listeners[type] ?? []) cb(e);
  }
  open(): void {
    this.readyState = this.OPEN;
    this.emit('open', {});
  }
}

interface FakeProcessor {
  onaudioprocess: ((e: unknown) => void) | null;
  connect(): void;
  disconnect(): void;
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  sampleRate = 48_000;
  currentTime = 0;
  state = 'running';
  destination = {};
  lastProcessor: FakeProcessor | null = null;
  lastBufferSourceStart: ((when: number) => void) | null = null;
  bufferSources: Array<{
    buffer: unknown;
    connect(): void;
    disconnect(): void;
    start(when: number): void;
    stop(): void;
    stopped: boolean;
    onended: (() => void) | null;
  }> = [];
  options: unknown;
  constructor(options?: unknown) {
    this.options = options;
    FakeAudioContext.instances.push(this);
  }
  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
  createMediaStreamSource(): { connect(): void; disconnect(): void } {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser(): { fftSize: number; getFloatTimeDomainData(a: Float32Array): void } {
    return { fftSize: 0, getFloatTimeDomainData() {} };
  }
  createScriptProcessor(): FakeProcessor {
    const p: FakeProcessor = { onaudioprocess: null, connect() {}, disconnect() {} };
    this.lastProcessor = p;
    return p;
  }
  createGain(): { gain: { value: number }; connect(): void; disconnect(): void } {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  createBuffer(_ch: number, len: number): { getChannelData(): Float32Array; duration: number } {
    return { getChannelData: () => new Float32Array(len), duration: len / 24000 };
  }
  createBufferSource(): FakeAudioContext['bufferSources'][number] {
    const node = {
      buffer: null as unknown,
      stopped: false,
      onended: null as (() => void) | null,
      connect() {},
      disconnect() {},
      stop() {
        node.stopped = true;
      },
      start: (when: number) => {
        this.lastBufferSourceStart = () => {};
        void when;
      },
    };
    this.bufferSources.push(node);
    return node;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

const micTrack = { kind: 'audio', enabled: true, stop() {} };
function fakeStream(): MediaStream {
  return {
    getTracks: () => [{ stop() {} }],
    getAudioTracks: () => [micTrack],
  } as unknown as MediaStream;
}

function noopCallbacks(over: Partial<AudioSessionCallbacks> = {}): AudioSessionCallbacks {
  return {
    onTranscriptPartial: () => {},
    onTranscriptFinal: () => {},
    onTtsStart: () => {},
    onTtsEnd: () => {},
    onBargeIn: () => {},
    onLevel: () => {},
    onError: () => {},
    onClose: () => {},
    ...over,
  };
}

const ME = {
  account: { accountId: 'acc-1', userPublicKey: 'pk', createdAt: 0 },
  surface: { surfaceId: 'web-1', surfaceKind: 'web', label: 'web:web-1' },
};
const TOKEN = { token: 'tok-abc', sessionId: 'sess-9', audioUrl: '/audio/sess-9', expiresAt: 999 };

describe('audioSession', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // localStorage credential so the rest client attaches a bearer AND so the
    // session can read its surfaceId from the credential's own `surface_id`
    // claim (audioSession reads identity from the credential, not me.surface).
    // A real-shaped 3-part EdDSA JWT with a base64url payload carrying the
    // surface claims; the signature is irrelevant client-side (the server
    // verifies on every request).
    const b64url = (o: unknown) =>
      btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const surfaceJwt = `${b64url({ alg: 'EdDSA' })}.${b64url({
      surface_id: 'web-1',
      surface_kind: 'web',
      sub: 'acc-1',
    })}.sig`;
    window.localStorage.setItem('patch.credential.v1', surfaceJwt);
    // Mock fetch for /api/auth/me and /api/voice/token.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/auth/me')) {
          return new Response(JSON.stringify(ME), { status: 200 });
        }
        if (url.endsWith('/api/voice/token')) {
          // Assert the body carries role + surfaceKind (the server schema is
          // .strict {chatId, role, surfaceKind}).
          const body = JSON.parse(String(init?.body ?? '{}'));
          expect(body).toEqual({ chatId: 'c1', role: 'voice-note', surfaceKind: 'web' });
          return new Response(JSON.stringify(TOKEN), { status: 200 });
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
  });

  async function open(
    cb: AudioSessionCallbacks,
    extra: Partial<Parameters<typeof openAudioSession>[0]> = {},
  ) {
    const p = openAudioSession({
      chatId: 'c1',
      role: 'voice-note',
      callbacks: cb,
      ...extra,
      deps: {
        WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
        getUserMedia: async () => fakeStream(),
        AudioContextImpl: FakeAudioContext as unknown as typeof AudioContext,
        resolveAudioUrl: (path) => `ws://daemon${path}`,
      },
    });
    // openAudioSession awaits api.me() + api.voiceToken() (real fetches) before
    // constructing the WS. Poll until the fake WS is created, then fire 'open'.
    for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    return { session: await p, ws };
  }

  it('opens the mic with echo cancellation on and noise suppression and gain control off', async () => {
    const seen: MediaStreamConstraints[] = [];
    const p = openAudioSession({
      chatId: 'c1',
      role: 'voice-note',
      callbacks: noopCallbacks(),
      deps: {
        WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
        getUserMedia: async (c) => (seen.push(c), fakeStream()),
        AudioContextImpl: FakeAudioContext as unknown as typeof AudioContext,
        resolveAudioUrl: (path) => `ws://daemon${path}`,
      },
    });
    for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    FakeWebSocket.instances[0]!.open();
    await p;
    expect(seen[0]!.audio).toEqual({
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
    });
  });

  it('in the desktop app, logs the microphone, output and processing a call ran on', async () => {
    const lines: string[] = [];
    const w = window as { patch?: unknown };
    const before = w.patch;
    w.patch = { logCallAudio: (d: string) => lines.push(d) };
    const mediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: async () => [
          { kind: 'audiooutput', deviceId: 'default', label: 'Default - Headphones' },
        ],
      },
    });
    try {
      const track = {
        kind: 'audio',
        label: 'Headset Microphone',
        stop() {},
        getSettings: () => ({
          echoCancellation: true,
          autoGainControl: false,
          noiseSuppression: false,
          sampleRate: 48000,
        }),
      };
      const p = openAudioSession({
        chatId: 'c1',
        role: 'voice-note',
        callbacks: noopCallbacks(),
        deps: {
          WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
          getUserMedia: async () =>
            ({ getTracks: () => [track], getAudioTracks: () => [track] }) as unknown as MediaStream,
          AudioContextImpl: FakeAudioContext as unknown as typeof AudioContext,
          resolveAudioUrl: (path) => `ws://daemon${path}`,
        },
      });
      for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 0));
      }
      FakeWebSocket.instances[0]!.open();
      await p;
      await vi.waitFor(() => expect(lines).toHaveLength(1));
      expect(lines[0]).toContain('mic="Headset Microphone"');
      expect(lines[0]).toContain('out="Default - Headphones"');
      expect(lines[0]).toContain('echoCancellation=true');
      expect(lines[0]).toContain('micRate=48000');
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: mediaDevices });
      w.patch = before;
    }
  });

  it('mints a token then sends a well-formed audio.session_start as the first frame', async () => {
    const { ws } = await open(noopCallbacks());
    expect(ws.url).toBe('ws://daemon/audio/sess-9');
    const first = JSON.parse(ws.sent[0] as string);
    expect(first).toMatchObject({
      type: 'audio.session_start',
      sessionId: 'sess-9',
      accountId: 'acc-1',
      surfaceId: 'web-1',
      surfaceKind: 'web',
      chatId: 'c1',
      role: 'voice-note',
      token: 'tok-abc',
    });
  });

  it('takeOver goes on the session_start frame when asked for', async () => {
    const { ws } = await open(noopCallbacks(), { takeOver: true });
    expect(JSON.parse(ws.sent[0] as string).takeOver).toBe(true);
  });

  it('a session_start frame carries no takeOver unless asked for', async () => {
    const { ws } = await open(noopCallbacks());
    expect('takeOver' in JSON.parse(ws.sent[0] as string)).toBe(false);
  });

  it('a normal session opens the default output, for the speech it plays', async () => {
    await open(noopCallbacks());
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    expect(ctx.options).toBeUndefined();
  });

  // Dictation's live preview only listens: it must not wake the output device
  // (the whoosh), and speech arriving on it is reported, not silently dropped.
  it('a silent session opens no output device and reports speech it cannot play', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }), { withMic: false, silent: true });
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    expect(ctx.options).toEqual({ sinkId: { type: 'none' } });
    ws.emit('message', { data: new Int16Array([1, 2, 3]).buffer });
    expect(ctx.bufferSources).toHaveLength(0);
    expect(onError).toHaveBeenCalledWith('speech arrived on a session opened without audio output');
  });

  it('dispatches transcript partial/final frames to the callbacks', async () => {
    const partial = vi.fn();
    const final = vi.fn();
    const { ws } = await open(
      noopCallbacks({ onTranscriptPartial: partial, onTranscriptFinal: final }),
    );
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.transcript_partial', sessionId: 'sess-9', text: 'hi' }),
    });
    ws.emit('message', {
      data: JSON.stringify({
        type: 'audio.transcript_final',
        sessionId: 'sess-9',
        text: 'hi there',
      }),
    });
    expect(partial).toHaveBeenCalledWith('hi');
    expect(final).toHaveBeenCalledWith('hi there', true);
  });

  it('barge-in frame fires the onBargeIn callback (TTS is cut locally)', async () => {
    const bargeIn = vi.fn();
    const { ws } = await open(noopCallbacks({ onBargeIn: bargeIn }));
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.barge_in', sessionId: 'sess-9', at: 1 }),
    });
    expect(bargeIn).toHaveBeenCalledOnce();
  });

  it('barge-in stops every chunk already scheduled, not only the ones still to come', async () => {
    const { ws } = await open(noopCallbacks());
    const ctx = FakeAudioContext.instances.at(-1) as FakeAudioContext;
    ws.emit('message', { data: new Int16Array(72_000).buffer });
    ws.emit('message', { data: new Int16Array(72_000).buffer });
    expect(ctx.bufferSources).toHaveLength(2);
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.barge_in', sessionId: 'sess-9', at: 1 }),
    });
    expect(ctx.bufferSources.every((n) => n.stopped)).toBe(true);
  });

  it('a chat switch moves the call bar to the new chat', async () => {
    const onChatSwitched = vi.fn();
    const { ws } = await open(noopCallbacks({ onChatSwitched }));
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.chat_switched', sessionId: 'sess-9', chatId: 'c2' }),
    });
    expect(onChatSwitched).toHaveBeenCalledWith('c2');
  });

  it('a failed voice tool is a notice the call carries on through, not an error', async () => {
    const onError = vi.fn();
    const onNotice = vi.fn();
    const { ws } = await open(noopCallbacks({ onError, onNotice }));
    for (const code of ['voice_tool_failed', 'voice_mcp_unavailable']) {
      ws.emit('message', {
        data: JSON.stringify({ type: 'audio.error', code, message: `${code} happened` }),
      });
    }
    expect(onNotice.mock.calls).toEqual([
      ['voice_tool_failed happened'],
      ['voice_mcp_unavailable happened'],
    ]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('a provider out of credits reaches onError as the plain sentence, with no code in front', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    const message = 'ElevenLabs is out of credits. Switch provider in Settings → Voice calls.';
    ws.emit('message', {
      data: JSON.stringify({
        type: 'audio.error',
        code: 'voice_provider_limit',
        provider: 'elevenlabs',
        message,
      }),
    });
    expect(onError).toHaveBeenCalledWith(message);
  });

  it('surfaces a backend audio.error to onError', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    ws.emit('message', {
      data: JSON.stringify({
        type: 'audio.error',
        code: 'concurrency_cap',
        message: 'too many sessions',
      }),
    });
    expect(onError).toHaveBeenCalledWith('concurrency_cap: too many sessions');
  });

  it('a host without the voice component opens first-use setup and reports a plain sentence', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    ws.emit('message', {
      data: JSON.stringify({
        type: 'audio.error',
        code: 'voice_component_missing',
        message: 'Voice is not set up on this host.',
      }),
    });
    expect(onError).toHaveBeenCalledWith('Voice is not set up on this host.');
    expect(useFeatureSetupStore.getState().request).toMatchObject({ feature: 'voice' });
    useFeatureSetupStore.getState().close();
  });

  it('a silent microphone reaches onNotice as the plain sentence and is not an error', async () => {
    const onError = vi.fn();
    const onNotice = vi.fn();
    const { ws } = await open(noopCallbacks({ onError, onNotice }));
    ws.emit('message', {
      data: JSON.stringify({
        type: 'audio.error',
        code: 'mic_silent',
        message: 'Your microphone is sending silence.',
      }),
    });
    expect(onNotice).toHaveBeenCalledWith('Your microphone is sending silence.');
    expect(onError).not.toHaveBeenCalled();
  });

  it('end() sends audio.session_end and closes the socket', async () => {
    const { session, ws } = await open(noopCallbacks());
    session.end('committed');
    const end = JSON.parse(ws.sent[ws.sent.length - 1] as string);
    expect(end).toMatchObject({
      type: 'audio.session_end',
      sessionId: 'sess-9',
      reason: 'committed',
    });
    expect(ws.readyState).toBe(3);
  });

  it('end() without a reason omits the reason key', async () => {
    const { session, ws } = await open(noopCallbacks());
    session.end();
    const end = JSON.parse(ws.sent[ws.sent.length - 1] as string);
    expect(end.type).toBe('audio.session_end');
    expect('reason' in end).toBe(false);
  });

  it('end() when the socket is already closed skips the session_end send but still closes/cleans up', async () => {
    const { session, ws } = await open(noopCallbacks());
    ws.readyState = 3; // CLOSED, simulating a socket that dropped already
    const sentBefore = ws.sent.length;
    expect(() => session.end('cancelled')).not.toThrow();
    expect(ws.sent.length).toBe(sentBefore); // no session_end frame sent
  });

  it('end() swallows a throw from ws.send (best-effort)', async () => {
    const { session, ws } = await open(noopCallbacks());
    ws.send = () => {
      throw new Error('socket gone');
    };
    expect(() => session.end('committed')).not.toThrow();
  });

  it('tts_chunk fires onTtsStart; tts_end fires onTtsEnd(bargedIn)', async () => {
    const onTtsStart = vi.fn();
    const onTtsEnd = vi.fn();
    const { ws } = await open(noopCallbacks({ onTtsStart, onTtsEnd }));
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.tts_chunk', sessionId: 'sess-9', samples: 100 }),
    });
    expect(onTtsStart).toHaveBeenCalledOnce();
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.tts_end', sessionId: 'sess-9', bargedIn: true }),
    });
    expect(onTtsEnd).toHaveBeenCalledWith(true);
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.tts_end', sessionId: 'sess-9' }),
    });
    expect(onTtsEnd).toHaveBeenLastCalledWith(false);
  });

  it('tts_end waits for the scheduled speech to be heard, then fires once', async () => {
    try {
      const onTtsEnd = vi.fn();
      const { ws } = await open(noopCallbacks({ onTtsEnd }));
      vi.useFakeTimers();
      const ctx = FakeAudioContext.instances.at(-1) as FakeAudioContext;
      // Three seconds of speech arrives at once, then tts_end straight after.
      ws.emit('message', { data: new Int16Array(72_000).buffer });
      ws.emit('message', { data: JSON.stringify({ type: 'audio.tts_end', sessionId: 'sess-9' }) });
      expect(onTtsEnd).not.toHaveBeenCalled();
      ctx.currentTime = 2.9;
      vi.advanceTimersByTime(2_900);
      expect(onTtsEnd).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      expect(onTtsEnd).toHaveBeenCalledOnce();
      expect(onTtsEnd).toHaveBeenCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a new utterance closes the previous one first, so no end is lost or reordered', async () => {
    try {
      const order: string[] = [];
      const { ws } = await open(
        noopCallbacks({
          onTtsStart: () => order.push('start'),
          onTtsEnd: () => order.push('end'),
        }),
      );
      vi.useFakeTimers();
      ws.emit('message', { data: new Int16Array(72_000).buffer });
      ws.emit('message', { data: JSON.stringify({ type: 'audio.tts_end', sessionId: 'sess-9' }) });
      ws.emit('message', {
        data: JSON.stringify({ type: 'audio.tts_chunk', sessionId: 'sess-9', samples: 10 }),
      });
      expect(order).toEqual(['end', 'start']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('End mid-sentence stops playback at once and drops audio still arriving', async () => {
    const { session, ws } = await open(noopCallbacks());
    const ctx = FakeAudioContext.instances.at(-1) as FakeAudioContext;
    const close = vi.spyOn(ctx, 'close');
    const create = vi.spyOn(ctx, 'createBufferSource');
    ws.emit('message', { data: new Int16Array(72_000).buffer });
    const scheduled = create.mock.calls.length;
    const t0 = Date.now();
    session.end('ended');
    expect(close).toHaveBeenCalledOnce();
    expect(Date.now() - t0).toBeLessThan(100);
    ws.emit('message', { data: new Int16Array(72_000).buffer });
    expect(create.mock.calls.length).toBe(scheduled);
  });

  it.each([
    ['', true],
    ['ended', true],
    ['transferred', true],
    ['ended_by_agent', false],
  ])(
    'a host close with reason %j drops queued speech at once: %s (only the agent’s goodbye plays out)',
    async (reason, closesAtOnce) => {
      try {
        const { ws } = await open(noopCallbacks());
        vi.useFakeTimers();
        const ctx = FakeAudioContext.instances.at(-1) as FakeAudioContext;
        const close = vi.spyOn(ctx, 'close');
        ws.emit('message', { data: new Int16Array(72_000).buffer });
        ws.emit('close', { reason });
        expect(close).toHaveBeenCalledTimes(closesAtOnce ? 1 : 0);
        vi.advanceTimersByTime(3_100);
        expect(close).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('a binary message plays back as TTS PCM16 (no callback dispatch)', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    const samples = new Int16Array([100, -200, 300]);
    // Odd trailing byte to exercise the byteLength-alignment guard.
    const buf = new ArrayBuffer(samples.byteLength + 1);
    new Int16Array(buf, 0, samples.length).set(samples);
    ws.emit('message', { data: buf });
    expect(onError).not.toHaveBeenCalled();
  });

  it('the reply’s audio and the host’s heartbeat reach their callbacks, when given', async () => {
    const onReplyAudio = vi.fn();
    const onHeartbeat = vi.fn();
    const { ws } = await open(noopCallbacks({ onReplyAudio, onHeartbeat }));
    ws.emit('message', { data: new Int16Array([1, 2]).buffer });
    const beat = { type: 'audio.heartbeat', sessionId: 'sess-9', n: 3, rttMs: 20 };
    ws.emit('message', { data: JSON.stringify(beat) });
    expect(onReplyAudio).toHaveBeenCalledTimes(1);
    expect(onHeartbeat).toHaveBeenCalledWith(beat);
    // A session that asked for neither is not troubled by them.
    FakeWebSocket.instances.length = 0;
    const plain = await open(noopCallbacks());
    plain.ws.emit('message', { data: new Int16Array([1]).buffer });
    plain.ws.emit('message', { data: JSON.stringify(beat) });
  });

  it('every session answers the host’s heartbeat at once, call or not (spec/07)', async () => {
    const { ws } = await open(noopCallbacks());
    ws.emit('message', {
      data: JSON.stringify({ type: 'audio.heartbeat', sessionId: 'sess-9', n: 4, rttMs: 12 }),
    });
    expect(JSON.parse(ws.sent.at(-1) as string)).toEqual({
      type: 'audio.heartbeat',
      sessionId: 'sess-9',
      n: 4,
    });
  });

  it('send() puts a line frame on an open socket, and reports false once it is closed', async () => {
    const { session, ws } = await open(noopCallbacks());
    const log = { type: 'audio.call_log' as const, sessionId: 'sess-9', entries: [] };
    expect(session.send(log)).toBe(true);
    expect(JSON.parse(ws.sent.at(-1) as string)).toEqual(log);
    session.end();
    expect(session.send(log)).toBe(false);
  });

  it('a session frame with an unhandled/dispatch-only type is a no-op (default branch)', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    ws.emit('message', {
      data: JSON.stringify({
        type: 'audio.session_start',
        sessionId: 'sess-9',
        accountId: 'acc-1',
        surfaceId: 'web-1',
        surfaceKind: 'web',
        chatId: 'c1',
        role: 'voice-note',
        token: 'tok',
      }),
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('a malformed JSON message frame surfaces onError instead of throwing', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    expect(() => ws.emit('message', { data: 'not json{{{' })).not.toThrow();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('malformed audio frame'));
  });

  it('a schema-invalid (but valid JSON) message frame surfaces onError', async () => {
    const onError = vi.fn();
    const { ws } = await open(noopCallbacks({ onError }));
    ws.emit('message', { data: JSON.stringify({ type: 'not.a.real.type' }) });
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('malformed audio frame'));
  });

  it('streams mic frames as PCM16 and reports an RMS level, resampling to 16kHz', async () => {
    const onLevel = vi.fn();
    const { ws } = await open(noopCallbacks({ onLevel }));
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    const processor = ctx.lastProcessor!;
    expect(processor.onaudioprocess).toBeTypeOf('function');
    const sentBefore = ws.sent.length;
    const channelData = new Float32Array(512).map((_, i) => Math.sin(i / 10) * 0.5);
    processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => channelData },
    });
    expect(onLevel).toHaveBeenCalled();
    const level = onLevel.mock.calls[0]![0] as number;
    expect(level).toBeGreaterThanOrEqual(0);
    expect(level).toBeLessThanOrEqual(1);
    expect(ws.sent.length).toBe(sentBefore + 1);
    expect(ws.sent[ws.sent.length - 1]).toBeInstanceOf(ArrayBuffer);
  });

  it('mutes: setMuted(true) suppresses mic frame sends; isMuted() reflects it', async () => {
    const { session, ws } = await open(noopCallbacks());
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    const processor = ctx.lastProcessor!;
    expect(session.isMuted()).toBe(false);
    session.setMuted(true);
    expect(session.isMuted()).toBe(true);
    const sentBefore = ws.sent.length;
    processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => new Float32Array(512) },
    });
    expect(ws.sent.length).toBe(sentBefore); // suppressed while muted
    session.setMuted(false);
    processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => new Float32Array(512) },
    });
    expect(ws.sent.length).toBe(sentBefore + 1);
  });

  it('onaudioprocess is a no-op once the socket has closed', async () => {
    const { ws } = await open(noopCallbacks());
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    const processor = ctx.lastProcessor!;
    ws.close();
    const sentBefore = ws.sent.length;
    expect(() =>
      processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(512) } }),
    ).not.toThrow();
    expect(ws.sent.length).toBe(sentBefore);
  });

  it('onaudioprocess is a no-op while the socket is not OPEN (mid-handshake readyState)', async () => {
    const { ws } = await open(noopCallbacks());
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    const processor = ctx.lastProcessor!;
    ws.readyState = 0; // CONNECTING
    const sentBefore = ws.sent.length;
    processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(512) } });
    expect(ws.sent.length).toBe(sentBefore);
  });

  it('fires onClose when the WSS closes', async () => {
    const onClose = vi.fn();
    const { ws } = await open(noopCallbacks({ onClose }));
    ws.close();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('resumes a suspended AudioContext before capture (gesture-loss workaround)', async () => {
    const p = openAudioSession({
      chatId: 'c1',
      role: 'voice-note',
      callbacks: noopCallbacks(),
      deps: {
        WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
        getUserMedia: async () => fakeStream(),
        AudioContextImpl: class extends FakeAudioContext {
          override state = 'suspended';
        } as unknown as typeof AudioContext,
        resolveAudioUrl: (path) => `ws://daemon${path}`,
      },
    });
    for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    await p;
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    expect(ctx.state).toBe('running');
  });

  it('rejects when the WSS errors before the handshake settles', async () => {
    const p = openAudioSession({
      chatId: 'c1',
      role: 'voice-note',
      callbacks: noopCallbacks(),
      deps: {
        WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
        getUserMedia: async () => fakeStream(),
        AudioContextImpl: FakeAudioContext as unknown as typeof AudioContext,
        resolveAudioUrl: (path) => `ws://daemon${path}`,
      },
    });
    for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const ws = FakeWebSocket.instances[0]!;
    ws.emit('error', new Event('error'));
    await expect(p).rejects.toThrow('audio WSS failed to open');
  });

  it('throws when no AudioContext implementation is available at all', async () => {
    const originalAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    await expect(
      openAudioSession({
        chatId: 'c1',
        role: 'voice-note',
        callbacks: noopCallbacks(),
        deps: {
          WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
          getUserMedia: async () => fakeStream(),
          resolveAudioUrl: (path) => `ws://daemon${path}`,
        },
      }),
    ).rejects.toThrow('Web Audio API unavailable');
    (window as unknown as { AudioContext?: unknown }).AudioContext = originalAudioContext;
  });

  it('uses all default deps (WebSocket/getUserMedia/AudioContext/resolveAudioUrl) when none are injected', async () => {
    const originalWebSocket = window.WebSocket;
    const originalAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;
    const originalMediaDevices = navigator.mediaDevices;
    (window as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: async () => fakeStream() },
      configurable: true,
    });

    const p = openAudioSession({ chatId: 'c1', role: 'voice-note', callbacks: noopCallbacks() });
    for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    // defaultResolveAudioUrl mounts on the current origin's ws(s) scheme.
    expect(ws.url).toBe(
      `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/audio/sess-9`,
    );
    ws.open();
    await p;

    (window as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
    (window as unknown as { AudioContext?: unknown }).AudioContext = originalAudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: originalMediaDevices,
      configurable: true,
    });
  });

  it('defaultResolveAudioUrl uses wss:// when the page is served over https', async () => {
    const originalWebSocket = window.WebSocket;
    const originalAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;
    const originalMediaDevices = navigator.mediaDevices;
    const originalLocation = window.location;
    (window as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: async () => fakeStream() },
      configurable: true,
    });
    Object.defineProperty(window, 'location', {
      value: { ...originalLocation, protocol: 'https:', host: originalLocation.host },
      configurable: true,
      writable: true,
    });

    const p = openAudioSession({ chatId: 'c1', role: 'voice-note', callbacks: noopCallbacks() });
    for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;
    expect(ws.url).toBe(`wss://${originalLocation.host}/audio/sess-9`);
    ws.open();
    await p;

    (window as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
    (window as unknown as { AudioContext?: unknown }).AudioContext = originalAudioContext;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: originalMediaDevices,
      configurable: true,
    });
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      configurable: true,
      writable: true,
    });
  });

  it('cleanup swallows a throw from processor/source/sink disconnect (best-effort teardown)', async () => {
    const onClose = vi.fn();
    const { session, ws } = await open(noopCallbacks({ onClose }));
    const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]!;
    ctx.lastProcessor!.disconnect = () => {
      throw new Error('already disconnected');
    };
    expect(() => session.end('committed')).not.toThrow();
    expect(ws.readyState).toBe(3);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a non-string, non-ArrayBuffer message payload (e.g. a Blob) is ignored, not played', async () => {
    const { ws } = await open(noopCallbacks());
    const blobLike = { size: 4 } as unknown; // not an ArrayBuffer instance
    expect(() => ws.emit('message', { data: blobLike })).not.toThrow();
  });

  it('throws when there is no surface credential (no bearer to identify the surface)', async () => {
    clearCredential();
    await expect(
      openAudioSession({
        chatId: 'c1',
        role: 'voice-note',
        callbacks: noopCallbacks(),
        deps: {
          WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
          getUserMedia: async () => fakeStream(),
          AudioContextImpl: FakeAudioContext as unknown as typeof AudioContext,
          resolveAudioUrl: (path) => `ws://daemon${path}`,
        },
      }),
    ).rejects.toThrow('no surface credential');
  });
});

describe('hasVoiceCredential', () => {
  afterEach(() => clearCredential());

  it('is false with no stored credential', () => {
    clearCredential();
    expect(hasVoiceCredential()).toBe(false);
  });

  it('is true once a well-formed credential is stored', () => {
    const b64url = (o: unknown) =>
      btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    saveCredential(`${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-1' })}.sig`);
    expect(hasVoiceCredential()).toBe(true);
  });

  // spec/07 § Direct provider sessions — the host's first frame says which way a
  // call's audio goes, so the microphone is held until it does.
  describe('a voice call: relay or run by the surface', () => {
    beforeEach(() => {
      FakeWebSocket.instances = [];
      const b64url = (o: unknown) =>
        btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      window.localStorage.setItem(
        'patch.credential.v1',
        `${b64url({ alg: 'EdDSA' })}.${b64url({ surface_id: 'web-1', surface_kind: 'web', sub: 'acc-1' })}.sig`,
      );
    });
    class FakeChannel {
      readyState = 'open';
      sent: Array<Record<string, any>> = [];
      onopen: (() => void) | null = null;
      onmessage: ((m: { data: string }) => void) | null = null;
      send(d: string): void {
        this.sent.push(JSON.parse(d));
      }
      close(): void {}
    }
    class FakePeer {
      static last: FakePeer;
      channel = new FakeChannel();
      ontrack = null;
      onconnectionstatechange = null;
      connectionState = 'new';
      constructor() {
        FakePeer.last = this;
      }
      addTrack(): void {}
      createDataChannel(): FakeChannel {
        queueMicrotask(() => this.channel.onopen?.());
        return this.channel;
      }
      async createOffer(): Promise<{ sdp: string }> {
        return { sdp: 'offer' };
      }
      async setLocalDescription(): Promise<void> {}
      async setRemoteDescription(): Promise<void> {}
      close(): void {}
    }

    async function call(
      over: Partial<Parameters<typeof openAudioSession>[0]['deps'] & object> = {},
    ) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith('/api/auth/me')) return new Response(JSON.stringify(ME));
          if (url.endsWith('/api/voice/token')) return new Response(JSON.stringify(TOKEN));
          throw new Error(`unexpected fetch ${url}`);
        }),
      );
      const errors: string[] = [];
      const p = openAudioSession({
        chatId: 'c1',
        role: 'voice-call',
        callbacks: noopCallbacks({ onError: (m) => errors.push(m) }),
        deps: {
          WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
          getUserMedia: async () => fakeStream(),
          AudioContextImpl: FakeAudioContext as unknown as typeof AudioContext,
          resolveAudioUrl: (path) => `ws://daemon${path}`,
          RTCPeerConnectionImpl: FakePeer as unknown as typeof RTCPeerConnection,
          fetchImpl: (async () => new Response('answer')) as unknown as typeof fetch,
          ...over,
        },
      });
      for (let i = 0; i < 50 && FakeWebSocket.instances.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 0));
      }
      const ws = FakeWebSocket.instances[0]!;
      ws.open();
      const session = await p;
      const processor = FakeAudioContext.instances.at(-1)!.lastProcessor!;
      const mic = (): void =>
        processor.onaudioprocess!({
          inputBuffer: { getChannelData: () => new Float32Array(2048).fill(0.1) },
        });
      const host = (f: Record<string, unknown>): void =>
        ws.emit('message', { data: JSON.stringify(f) });
      const pcmSent = (): number => ws.sent.filter((d) => typeof d !== 'string').length;
      return { session, ws, mic, host, pcmSent, errors };
    }

    it('holds the microphone until the host answers, then sends it on a relay', async () => {
      const { ws, mic, host, pcmSent } = await call();
      mic();
      mic();
      expect(pcmSent()).toBe(0);
      host({ type: 'audio.heartbeat', sessionId: 'sess-9', n: 1, at: 1 });
      expect(pcmSent()).toBe(0);
      host({ type: 'audio.state', sessionId: 'sess-9', state: 'listening' });
      expect(pcmSent()).toBe(2);
      mic();
      expect(pcmSent()).toBe(3);
      expect(ws.sent.some((d) => typeof d === 'string' && d.includes('direct'))).toBe(false);
    });

    it('a client secret from the host means the call runs with the provider: no microphone goes up the socket', async () => {
      const { ws, mic, host, pcmSent, session } = await call();
      mic();
      host({
        type: 'audio.direct_session',
        sessionId: 'sess-9',
        provider: 'openai',
        model: 'gpt-realtime',
        clientSecret: 'ek_1',
        expiresAt: Date.now() + 60_000,
      });
      await vi.waitFor(() => expect(FakePeer.last).toBeDefined());
      await vi.waitFor(() =>
        expect(
          ws.sent.filter((d) => typeof d === 'string' && d.includes('"audio.state"')),
        ).toHaveLength(1),
      );
      mic();
      mic();
      expect(pcmSent()).toBe(0);
      // A tool call from the provider reaches the host as a frame.
      FakePeer.last.channel.onmessage!({
        data: JSON.stringify({
          type: 'response.function_call_arguments.done',
          call_id: 'c1',
          name: 'check_status',
          arguments: '{}',
        }),
      });
      const toolCall = ws.sent
        .filter((d): d is string => typeof d === 'string')
        .map((d) => JSON.parse(d))
        .find((f) => f.type === 'audio.direct_tool_call');
      expect(toolCall).toMatchObject({ callId: 'c1', name: 'check_status' });
      // The host's answer goes to the provider.
      host({ type: 'audio.direct_tool_result', sessionId: 'sess-9', callId: 'c1', output: '{}' });
      expect(FakePeer.last.channel.sent.map((e) => e['type'])).toEqual([
        'conversation.item.create',
        'response.create',
      ]);
      // Muting switches the track off, because the provider hears it itself.
      session.setMuted(true);
      expect(micTrack.enabled).toBe(false);
      session.setMuted(false);
      expect(micTrack.enabled).toBe(true);
      session.end('cancelled');
    });

    it('a call the provider refuses is reported to the host, which ends it', async () => {
      const { host, ws } = await call({
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ error: { code: 'invalid_request_error', message: 'no' } }),
            {
              status: 401,
            },
          )) as unknown as typeof fetch,
      });
      host({
        type: 'audio.direct_session',
        sessionId: 'sess-9',
        provider: 'openai',
        model: 'gpt-realtime',
        clientSecret: 'ek_1',
        expiresAt: Date.now() + 60_000,
      });
      await vi.waitFor(() =>
        expect(
          ws.sent
            .filter((d): d is string => typeof d === 'string')
            .map((d) => JSON.parse(d))
            .find((f) => f.type === 'audio.direct_error'),
        ).toMatchObject({ code: 'invalid_request_error', message: expect.stringContaining('401') }),
      );
    });
  });
});
