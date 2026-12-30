// Direct calls on the server (spec/07 § Direct calls; spec/05 § Speech engines):
// the cloud speech routes carry one utterance or one reply piece to the chat's
// host and back, the turn route lands the words as a voice turn, and each
// surface's engine report is kept for Settings.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { SpeechEngineStore } from '../src/speech-engines.js';

class FakeDirectHost extends InProcessHostLink {
  sent: WireEvent[] = [];
  answer: 'ok' | 'key_missing' | 'silent' | 'bare' = 'ok';
  /** How a streamed speak is answered: chunks then the answer, or a death part-way. */
  streaming: 'chunks' | 'dies' | 'out-of-order' | 'hold' = 'chunks';

  /** A frame addressed to the host reaches it as one the server routes there. */
  override sendTo(_hostId: string, surfaceId: string, event: WireEvent): boolean {
    return this.send(surfaceId, event);
  }

  override send(surfaceId: string, event: WireEvent): boolean {
    const sent = super.send(surfaceId, event);
    this.sent.push(event);
    if (this.answer === 'silent') return sent;
    // A host that says ok and sends nothing back.
    if (this.answer === 'bare' && event.type === 'patch.voice.direct_transcribe_request') {
      this.emit({
        type: 'patch.voice.direct_transcribe_response',
        requestId: event.requestId,
        ok: true,
      });
    }
    if (
      this.answer === 'bare' &&
      event.type === 'patch.voice.direct_speak_request' &&
      event.stream !== true
    ) {
      this.emit({
        type: 'patch.voice.direct_speak_response',
        requestId: event.requestId,
        ok: true,
      });
    }
    if (this.answer === 'bare') return sent;
    if (event.type === 'patch.voice.direct_transcribe_request') {
      this.emit(
        this.answer === 'ok'
          ? {
              type: 'patch.voice.direct_transcribe_response',
              requestId: event.requestId,
              ok: true,
              transcript: 'what is left',
              costUsd: 0.001,
            }
          : {
              type: 'patch.voice.direct_transcribe_response',
              requestId: event.requestId,
              ok: false,
              error: { code: 'key_missing', message: 'no Groq key is set on this host' },
            },
      );
    }
    if (event.type === 'patch.voice.direct_speak_request' && event.stream === true) {
      const chunk = (seq: number, pcmBase64: string) =>
        this.emit({
          type: 'patch.voice.direct_speak_chunk',
          requestId: event.requestId,
          seq,
          pcmBase64,
        });
      if (this.answer === 'key_missing') {
        this.emit({
          type: 'patch.voice.direct_speak_response',
          requestId: event.requestId,
          ok: false,
          error: { code: 'key_missing', message: 'no OpenAI key is set on this host' },
        });
      } else if (this.streaming === 'hold') {
        chunk(0, 'AAEC');
      } else if (this.streaming === 'out-of-order') {
        chunk(1, 'AAEC');
      } else {
        chunk(0, 'AAEC');
        chunk(1, 'AwQF');
        this.emit(
          this.streaming === 'dies'
            ? {
                type: 'patch.voice.direct_speak_response',
                requestId: event.requestId,
                ok: false,
                error: { code: 'engine_failed', message: 'connection reset' },
              }
            : {
                type: 'patch.voice.direct_speak_response',
                requestId: event.requestId,
                ok: true,
                costUsd: 0.002,
              },
        );
      }
      return sent;
    }
    if (event.type === 'patch.voice.direct_speak_request') {
      this.emit(
        this.answer === 'ok'
          ? {
              type: 'patch.voice.direct_speak_response',
              requestId: event.requestId,
              ok: true,
              pcmBase64: 'AAEC',
              costUsd: null,
            }
          : {
              type: 'patch.voice.direct_speak_response',
              requestId: event.requestId,
              ok: false,
              error: { code: 'engine_failed', message: 'HTTP 429', retryAfterMs: 1500 },
            },
      );
    }
    return sent;
  }
}

describe('direct call routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-direct-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function makeApp(kind: 'desktop' | 'terminal' = 'desktop') {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(43));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: kind, label: 'mac', issuedAt: 1 });
    const hostLink = new FakeDirectHost();
    const built = await buildAll({
      logger: false,
      registry,
      hostLink,
      directSpeechTimeoutMs: 200,
    });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/c1' });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: kind,
      label: 'mac',
    });
    return { built, hostLink, auth: { authorization: `Bearer ${jwt}` } };
  }

  it('transcribe relays the clip to the chat’s host on the chosen engine and model', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/transcribe',
        headers: auth,
        payload: {
          chatId: 'c1',
          engine: 'groq',
          model: 'whisper-large-v3',
          audioBase64: 'UklGRg==',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, transcript: 'what is left', costUsd: 0.001 });
      const req = hostLink.sent.find((e) => e.type === 'patch.voice.direct_transcribe_request');
      expect(req).toMatchObject({ chatId: 'c1', engine: 'groq', model: 'whisper-large-v3' });
    } finally {
      await built.app.close();
    }
  });

  it('an ok answer with nothing in it is a failure, not an empty transcript or silence', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      hostLink.answer = 'bare';
      const transcribe = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/transcribe',
        headers: auth,
        payload: { chatId: 'c1', engine: 'groq', audioBase64: 'UklGRg==' },
      });
      expect(transcribe.statusCode).toBe(424);
      expect(transcribe.json()).toEqual({ error: 'internal', message: 'transcription failed' });
      const speak = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/speak',
        headers: auth,
        payload: {
          chatId: 'c1',
          engine: 'openai',
          model: 'gpt-4o-mini-tts',
          voice: 'coral',
          sound: { speed: 1 },
          text: 'All done.',
        },
      });
      expect(speak.statusCode).toBe(424);
      expect(speak.json()).toEqual({ error: 'internal', message: 'speech failed' });
    } finally {
      await built.app.close();
    }
  });

  it('a host refusal names the engine; an unknown engine or chat is refused', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      hostLink.answer = 'key_missing';
      const post = (payload: object) =>
        built.app.inject({
          method: 'POST',
          url: '/api/voice/direct/transcribe',
          headers: auth,
          payload,
        });
      const res = await post({ chatId: 'c1', engine: 'groq', audioBase64: 'UklGRg==' });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toMatch(/no Groq key/);
      expect(
        (await post({ chatId: 'c1', engine: 'parakeet', audioBase64: 'AA==' })).statusCode,
      ).toBe(400);
      expect((await post({ chatId: 'nope', engine: 'groq', audioBase64: 'AA==' })).statusCode).toBe(
        404,
      );
    } finally {
      await built.app.close();
    }
  });

  it('speak returns 24 kHz PCM from the host, and a silent host times out loudly', async () => {
    const { built, hostLink, auth } = await makeApp();
    const body = {
      chatId: 'c1',
      engine: 'openai',
      model: 'gpt-4o-mini-tts',
      voice: 'coral',
      sound: { speed: 1 },
      text: 'All done.',
    };
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/speak',
        headers: auth,
        payload: body,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ok: true,
        pcmBase64: 'AAEC',
        sampleRate: 24000,
        costUsd: null,
      });
      hostLink.answer = 'key_missing';
      const failed = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/speak',
        headers: auth,
        payload: body,
      });
      expect(failed.statusCode).toBe(424);
      expect(failed.json()).toEqual({
        error: 'engine_failed',
        message: 'HTTP 429',
        retryAfterMs: 1500,
      });
      hostLink.answer = 'silent';
      const timeout = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/speak',
        headers: auth,
        payload: body,
      });
      expect(timeout.statusCode).toBe(424);
      expect(timeout.json().error).toBe('daemon_timeout');
    } finally {
      await built.app.close();
    }
  });

  describe('a streamed speak', () => {
    const body = {
      chatId: 'c1',
      engine: 'openai',
      model: 'gpt-4o-mini-tts',
      voice: 'coral',
      sound: { speed: 1 },
      text: 'All done.',
      stream: true,
    };
    const lines = (text: string) =>
      text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    interface Injected {
      statusCode: number;
      body: string;
      headers: Record<string, unknown>;
      json(): { message: string };
    }
    const speak = (
      built: { app: { inject: (o: object) => Promise<Injected> } },
      auth: object,
    ): Promise<Injected> =>
      built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/speak',
        headers: auth,
        payload: body,
      });

    it('relays each chunk as a line, in order, then the price', async () => {
      const { built, hostLink, auth } = await makeApp();
      try {
        const res = await speak(built, auth);
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/application\/x-ndjson/);
        expect(lines(res.body)).toEqual([
          { pcmBase64: 'AAEC', sampleRate: 24000 },
          { pcmBase64: 'AwQF', sampleRate: 24000 },
          { done: true, costUsd: 0.002 },
        ]);
        const asked = hostLink.sent.find((e) => e.type === 'patch.voice.direct_speak_request');
        expect(asked).toMatchObject({ stream: true });
      } finally {
        await built.app.close();
      }
    });

    it('a failure before any audio is the ordinary error; one part-way is a line naming it', async () => {
      const { built, hostLink, auth } = await makeApp();
      try {
        hostLink.answer = 'key_missing';
        const early = await speak(built, auth);
        expect(early.statusCode).toBe(409);
        expect(early.json().message).toMatch(/no OpenAI key/);
        hostLink.answer = 'ok';
        hostLink.streaming = 'dies';
        const late = await speak(built, auth);
        expect(late.statusCode).toBe(200);
        expect(lines(late.body).at(-1)).toEqual({
          error: { code: 'engine_failed', message: 'connection reset' },
        });
      } finally {
        await built.app.close();
      }
    });

    it('audio out of order is refused loudly, and a silent host times out', async () => {
      const { built, hostLink, auth } = await makeApp();
      try {
        hostLink.streaming = 'out-of-order';
        const bad = await speak(built, auth);
        expect(bad.statusCode).toBe(424);
        expect(bad.json().message).toMatch(/out of order/);
        hostLink.answer = 'silent';
        expect((await speak(built, auth)).statusCode).toBe(424);
      } finally {
        await built.app.close();
      }
    });

    it('tells the host to stop the engine when the device hangs up', async () => {
      const { built, hostLink, auth } = await makeApp();
      try {
        hostLink.streaming = 'hold';
        await built.app.listen({ port: 0, host: '127.0.0.1' });
        const port = (built.app.server.address() as { port: number }).port;
        const abort = new AbortController();
        const res = await fetch(`http://127.0.0.1:${port}/api/voice/direct/speak`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: abort.signal,
        });
        const reader = res.body!.getReader();
        const first = await reader.read();
        expect(new TextDecoder().decode(first.value)).toContain('AAEC');
        abort.abort();
        await vi.waitFor(() =>
          expect(hostLink.sent.some((e) => e.type === 'patch.voice.direct_speak_cancel')).toBe(
            true,
          ),
        );
        const asked = hostLink.sent.find((e) => e.type === 'patch.voice.direct_speak_request');
        const cancel = hostLink.sent.find((e) => e.type === 'patch.voice.direct_speak_cancel');
        expect(cancel).toMatchObject({
          requestId: (asked as { requestId: string }).requestId,
          chatId: 'c1',
        });
      } finally {
        await built.app.close();
      }
    });
  });

  it('turn injects the words as a voice turn of the caller’s own kind', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/turn',
        headers: auth,
        payload: { chatId: 'c1', text: '  ship it  ' },
      });
      expect(res.statusCode).toBe(200);
      const input = hostLink.sent.find((e) => e.type === 'chat.input');
      expect(input).toMatchObject({
        chatId: 'c1',
        message: 'ship it',
        source: { kind: 'voice-app', surfaceKind: 'desktop' },
      });
    } finally {
      await built.app.close();
    }
  });

  it('start tells the chat’s host a direct call opened, so it leaves the Call started line', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/start',
        headers: auth,
        payload: { chatId: 'c1', callId: 'call-1' },
      });
      expect(res.statusCode).toBe(200);
      expect(hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_start')).toEqual({
        type: 'patch.voice.direct_call_start',
        chatId: 'c1',
        callId: 'call-1',
      });
    } finally {
      await built.app.close();
    }
  });

  it('start passes the call’s record id on, so the host marks the call live', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/start',
        headers: auth,
        payload: { chatId: 'c1', callId: 'call-1' },
      });
      expect(res.statusCode).toBe(200);
      expect(hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_start')).toEqual({
        type: 'patch.voice.direct_call_start',
        chatId: 'c1',
        callId: 'call-1',
      });
    } finally {
      await built.app.close();
    }
  });

  it('timing passes the device’s turn timings to the chat’s host, stamped with its kind', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const lines = [{ at: 1, line: 'reply text 900ms after the turn was sent' }];
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/timing',
        headers: auth,
        payload: { chatId: 'c1', callId: 'call-1', lines },
      });
      expect(res.statusCode).toBe(200);
      const sent = hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_timing');
      expect(sent).toMatchObject({ chatId: 'c1', callId: 'call-1', lines });
      expect(typeof (sent as { surfaceKind?: unknown }).surfaceKind).toBe('string');
    } finally {
      await built.app.close();
    }
  });

  it('start refuses a chat that does not exist', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/start',
        headers: auth,
        payload: { chatId: 'nope', callId: 'call-1' },
      });
      expect(res.statusCode).toBe(404);
      expect(hostLink.sent.some((e) => e.type === 'patch.voice.direct_call_start')).toBe(false);
    } finally {
      await built.app.close();
    }
  });

  it('end tells the chat’s host the call ended, with what the device counted, stamped with its kind', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const usage = {
        stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [2.5] },
        tts: { engine: 'kokoro', model: 'kokoro-82m', requests: 0, characters: 0 },
      };
      const before = Date.now();
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/end',
        headers: auth,
        payload: { chatId: 'c1', startedAt: before - 52_000, usage },
      });
      expect(res.statusCode).toBe(200);
      const end = hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_end');
      expect(end).toMatchObject({
        chatId: 'c1',
        surfaceKind: 'desktop',
        startedAt: before - 52_000,
        usage,
      });
      expect((end as { endedAt: number }).endedAt).toBeGreaterThanOrEqual(before);
      expect((end as { callId: string }).callId).toMatch(/.+/);
    } finally {
      await built.app.close();
    }
  });

  it('end carries the call record it ended, so every device’s part of one call is one line', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const usage = {
        stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [3] },
        tts: { engine: 'android', model: 'android-tts', requests: 0, characters: 0 },
      };
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/end',
        headers: auth,
        payload: { chatId: 'c1', callId: 'call-7', startedAt: 1, usage },
      });
      expect(res.statusCode).toBe(200);
      expect(hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_end')).toMatchObject({
        callId: 'call-7',
      });
    } finally {
      await built.app.close();
    }
  });

  it('end and turn say no host took them, and a late end keeps the time the call ended', async () => {
    const { built, hostLink, auth } = await makeApp();
    const usage = {
      stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [3] },
      tts: { engine: 'android', model: 'android-tts', requests: 0, characters: 0 },
    };
    const post = (route: string, payload: object) =>
      built.app.inject({
        method: 'POST',
        url: `/api/voice/direct/${route}`,
        headers: auth,
        payload,
      });
    const end = { chatId: 'c1', callId: 'call-7', startedAt: 1, endedAt: 60_001, usage };
    try {
      const send = vi.spyOn(hostLink, 'send').mockReturnValue(false);
      for (const res of [
        await post('end', end),
        await post('turn', { chatId: 'c1', text: 'hi' }),
      ]) {
        expect(res.statusCode).toBe(503);
        expect(res.json().error).toBe('host_offline');
      }
      send.mockRestore();
      expect((await post('end', end)).statusCode).toBe(200);
      expect(hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_end')).toMatchObject({
        callId: 'call-7',
        endedAt: 60_001,
      });
    } finally {
      await built.app.close();
    }
  });

  it('reading passes where the device would carry on reading to the call’s host, stamped with who said it', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/reading',
        headers: auth,
        payload: { chatId: 'c1', callId: 'call-7', seq: 12, offset: 40 },
      });
      expect(res.statusCode).toBe(200);
      expect(hostLink.sent.find((e) => e.type === 'patch.voice.direct_call_reading')).toMatchObject(
        {
          chatId: 'c1',
          callId: 'call-7',
          seq: 12,
          offset: 40,
          surfaceId: expect.any(String),
        },
      );
    } finally {
      await built.app.close();
    }
  });

  it('end refuses a usage the wire does not describe', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/end',
        headers: auth,
        payload: { chatId: 'c1', startedAt: 1, usage: { stt: { engine: 'groq' } } },
      });
      expect(res.statusCode).toBe(400);
      expect(hostLink.sent.some((e) => e.type === 'patch.voice.direct_call_end')).toBe(false);
    } finally {
      await built.app.close();
    }
  });

  it('a terminal cannot make a direct call', async () => {
    const { built, auth } = await makeApp('terminal');
    try {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/turn',
        headers: auth,
        payload: { chatId: 'c1', text: 'hi' },
      });
      expect(res.statusCode).toBe(403);
    } finally {
      await built.app.close();
    }
  });
});

describe('SpeechEngineStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-speech-engines-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps each surface’s last report across a restart', () => {
    const a = new SpeechEngineStore({ dataDir: dir, nowMs: () => 5 });
    a.set('s1', { stt: [{ engine: 'parakeet', where: 'device', models: ['p'] }], tts: [] });
    const b = new SpeechEngineStore({ dataDir: dir });
    expect(b.get('s1')).toEqual({
      stt: [{ engine: 'parakeet', where: 'device', models: ['p'] }],
      tts: [],
      reportedAt: 5,
    });
    expect(JSON.parse(readFileSync(join(dir, 'speech-engines.json'), 'utf8')).s1).toBeDefined();
  });

  it('a corrupt file is logged and read as empty, never thrown', () => {
    writeFileSync(join(dir, 'speech-engines.json'), '{nope');
    const warns: string[] = [];
    const s = new SpeechEngineStore({
      dataDir: dir,
      logger: { warn: (_o: unknown, m?: string) => void warns.push(m ?? '') },
    });
    expect(s.get('s1')).toBeUndefined();
    expect(warns[0]).toMatch(/unreadable/);
  });
});
