// A call's session outlives its connection (spec/07 § A dropped call comes
// back). When the device's line goes quiet the host keeps the session — its
// provider conversation, open hand-offs and pending pushes — for the resume
// window, and the device's redial puts a new connection back on it. Real
// sockets; the Gemini end is an in-memory fake. Time is faked, the sockets
// are not.

import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import pino from 'pino';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { WebSocket as WsSocket } from 'ws';
import { makeCalls } from './helpers/calls.js';
import type { CallRecord } from '@patch/wire';
import { fakeVoiceAgent } from './helpers/fakeVoiceAgent.js';
import { startAudioServer, type AudioServerHandle } from '../src/audio/server.js';
import { createWhisper } from '../src/audio/whisper.js';
import { createKokoro } from '../src/audio/kokoro.js';
import { MockVad } from '../src/audio/vad.js';
import {
  CALL_RESUME_WINDOW_MS,
  decodeAudio,
  encodeAudio,
  type AudioEvent,
} from '@patch/wire/audio';

const SECRET = 'unit-test-internal-token-aaaaaaaaaa';
const logger = pino({ level: 'silent' });

class FakeGemini extends EventEmitter {
  sent: string[] = [];
  constructor(public readonly url: string) {
    super();
  }
  send(data: string): void {
    this.sent.push(data);
    if ((JSON.parse(data) as { setup?: unknown }).setup) {
      queueMicrotask(() => this.emit('message', JSON.stringify({ setupComplete: {} }), false));
    }
  }
  close(): void {}
  said(text: string): boolean {
    return this.sent.some((s) => s.includes(text));
  }
}

function mintToken(sessionId: string): string {
  const claims = Buffer.from(
    JSON.stringify({
      accountId: 'a',
      surfaceId: 'phone',
      sessionId,
      chatId: 'c1',
      exp: Date.now() + 600_000,
      jti: `jti-${sessionId}`,
    }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', SECRET).update(claims).digest().toString('base64url');
  return `${claims}.${sig}`;
}

/**
 * Let real socket I/O run; the fake clock does not move. With a condition, waits for that fact
 * (on the real clock, since `Date` is faked) and fails if it never holds: a fixed number of
 * turns is too few on a loaded machine, and giving up quietly leaves a socket half open.
 */
async function io(until?: () => boolean): Promise<void> {
  if (until === undefined) {
    for (let i = 0; i < 400; i++) await new Promise((r) => setImmediate(r));
    return;
  }
  const deadline = performance.now() + 10_000;
  while (!until()) {
    if (performance.now() > deadline) throw new Error('io: the awaited fact never held');
    await new Promise((r) => setImmediate(r));
  }
}

interface Device {
  ws: WebSocket;
  frames: AudioEvent[];
  closed: boolean;
}

let server: (AudioServerHandle & { port: number }) | undefined;
let geminis: FakeGemini[] = [];
let calls = makeCalls();
let ended: string[] = [];
let hostBack: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.useRealTimers();
});

async function start(restored?: CallRecord[]): Promise<void> {
  geminis = [];
  calls = makeCalls(restored === undefined ? {} : { saved: restored });
  ended = [];
  hostBack = [];
  const agent = fakeVoiceAgent();
  const handle = await startAudioServer({
    host: '127.0.0.1',
    port: 0,
    logger,
    internalToken: SECRET,
    whisper: createWhisper({ backend: 'mock', logger }),
    tts: createKokoro({ backend: 'mock', logger }),
    makeVad: () => new MockVad(),
    submitUserTurn: async () => 'ok',
    chatExists: () => true,
    ...agent,
    geminiWsCtor: function (url: string): FakeGemini {
      const g = new FakeGemini(url);
      queueMicrotask(() => g.emit('open'));
      geminis.push(g);
      return g;
    } as unknown as new (url: string) => WsSocket,
    calls: calls.calls,
    onCallEnded: (info) => ended.push(info.init.sessionId),
    onCallRestored: (chatId) => hostBack.push(chatId),
  });
  calls.attach(handle);
  server = Object.assign(handle, { port: handle.address().port });
}

/** Dial as the phone does; `resumes` names the session a redial wants back. */
async function dial(sessionId: string, resumes?: string, callId?: string): Promise<Device> {
  const ws = new WebSocket(`ws://127.0.0.1:${server!.port}/audio/${sessionId}`);
  const device: Device = { ws, frames: [], closed: false };
  ws.on('message', (data, isBinary) => {
    if (!isBinary) device.frames.push(decodeAudio(data.toString()));
  });
  ws.on('close', () => {
    device.closed = true;
  });
  let open = false;
  ws.once('open', () => {
    open = true;
  });
  await io(() => open);
  ws.send(
    encodeAudio({
      type: 'audio.session_start',
      sessionId,
      accountId: 'a',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      chatId: 'c1',
      role: 'voice-call',
      token: mintToken(sessionId),
      mode: 'call',
      ...(resumes !== undefined ? { resumes } : {}),
      ...(callId !== undefined ? { callId } : {}),
    }),
  );
  await io(() => device.frames.length > 0 || device.closed);
  return device;
}

/** The device's connection drops and it is gone for `ms`: the host holds the call. */
async function stall(device: Device, ms: number): Promise<void> {
  device.ws.terminate();
  await io(() => device.closed);
  await vi.advanceTimersByTimeAsync(ms);
  expect(device.closed).toBe(true);
}

describe('a dropped call is held and resumed', () => {
  test.each([5_000, 20_000])(
    'a %i ms drop keeps the session, and the redial resumes it with the answer owed',
    async (silenceMs) => {
      await start();
      const first = await dial('s1');
      expect(geminis).toHaveLength(1);
      await stall(first, silenceMs);

      // Held, not ended: still the same call, its line lost.
      expect(server!.sessionById('s1')).toBeDefined();
      expect(calls.calls.snapshot()).toMatchObject([{ state: 'lost', sessionId: 's1' }]);
      expect(ended).toEqual([]);

      // An answer arrives while the line is down: it waits, it is not said to nobody.
      server!.sessionById('s1')!.pushMessage('Answer from the chat: milk added', {
        handoffSettled: false,
      });
      await io();
      expect(geminis[0]!.said('milk added')).toBe(false);

      const second = await dial('s2', 's1');
      // The same provider conversation: no new Gemini socket, no new start context.
      expect(geminis).toHaveLength(1);
      expect(geminis[0]!.sent.filter((s) => s.includes('"setup"'))).toHaveLength(1);
      // The device is told the line is back by a turn state, and it is the same call.
      expect(second.frames.some((f) => f.type === 'audio.state' && f.sessionId === 's1')).toBe(
        true,
      );
      expect(calls.calls.snapshot()).toMatchObject([{ state: 'live', sessionId: 's1' }]);
      expect(new Set(calls.records.map((r) => r.callId)).size).toBe(1);
      // The answer owed is delivered now the line is back.
      await io(() => geminis[0]!.said('milk added'));
      expect(geminis[0]!.said('milk added')).toBe(true);
      expect(ended).toEqual([]);

      // The resumed connection is the session's line: it is heartbeated, and the call
      // ends when the server tells the host (spec/07 § Ending a call).
      server!.endSession('s1');
      await io(() => ended.length > 0);
      expect(ended).toEqual(['s1']);
      expect(server!.sessionById('s1')).toBeUndefined();
    },
  );

  test('the window running out ends the call; an attempt to resume after it is ended too, never given a new session', async () => {
    await start();
    const first = await dial('s1');
    await stall(first, 5_000);
    await vi.advanceTimersByTimeAsync(CALL_RESUME_WINDOW_MS);
    expect(server!.sessionById('s1')).toBeUndefined();
    expect(ended).toEqual(['s1']);
    expect(calls.records.at(-1)).toMatchObject({ state: 'ended', endReason: 'line_lost' });

    const ws = new WebSocket(`ws://127.0.0.1:${server!.port}/audio/s2`);
    let reason: string | null = null;
    ws.on('close', (_code, r) => {
      reason = r.toString();
    });
    await io(() => ws.readyState === WebSocket.OPEN);
    ws.send(
      encodeAudio({
        type: 'audio.session_start',
        sessionId: 's2',
        accountId: 'a',
        surfaceId: 'phone',
        surfaceKind: 'mobile',
        chatId: 'c1',
        role: 'voice-call',
        token: mintToken('s2'),
        mode: 'call',
        resumes: 's1',
      }),
    );
    await io(() => reason !== null);
    expect(reason).toBe('ended_by_agent');
    expect(geminis).toHaveLength(1);
    expect(calls.calls.snapshot()).toEqual([]);
  });

  test('after a restart the saved call is lost, a redial by its id opens a new session on it, and the chat is told once', async () => {
    const saved: CallRecord = {
      callId: 'call-1',
      kind: 'agent',
      chatId: 'c1',
      state: 'live',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      sessionId: 'before-restart',
      startedAt: 1,
      rev: 7,
    };
    await start([saved]);
    calls.calls.restore();
    expect(calls.calls.get('call-1')).toMatchObject({ state: 'lost', rev: 8 });
    const device = await dial('s2', undefined, 'call-1');
    await io(() => geminis.length > 0 && hostBack.length > 0);
    expect(geminis).toHaveLength(1);
    expect(server!.sessionById('s2')).toBeDefined();
    expect(hostBack).toEqual(['c1']);
    expect(geminis[0]!.said('The host restarted during this call')).toBe(true);
    expect(calls.calls.get('call-1')).toMatchObject({ sessionId: 's2' });
    expect(device.closed).toBe(false);
  });

  test('after a restart the window running out ends the call as host_restarted', async () => {
    await start([
      {
        callId: 'call-1',
        kind: 'agent',
        chatId: 'c1',
        state: 'live',
        surfaceId: 'phone',
        surfaceKind: 'mobile',
        sessionId: 'before-restart',
        startedAt: 1,
        rev: 7,
      },
    ]);
    calls.calls.restore();
    await vi.advanceTimersByTimeAsync(CALL_RESUME_WINDOW_MS);
    expect(calls.records.at(-1)).toMatchObject({ state: 'ended', endReason: 'host_restarted' });
  });

  test('a redial naming a call this host never held is ended, not given a session', async () => {
    await start();
    const device = await dial('s2', undefined, 'never-existed');
    await io(() => device.closed);
    expect(device.closed).toBe(true);
    expect(geminis).toHaveLength(0);
  });

  test('a device that dials a fresh call ends the one it left held, at once', async () => {
    await start();
    const first = await dial('s1');
    await stall(first, 4_000);
    expect(server!.sessionById('s1')).toBeDefined();

    // No `resumes`: the device did not redial, it started over.
    await dial('s2');
    expect(server!.sessionById('s1')).toBeUndefined();
    expect(server!.sessionById('s2')).toBeDefined();
    expect(ended).toEqual(['s1']);
    expect(calls.records.filter((r) => r.state === 'ended')).toMatchObject([
      { endReason: 'replaced_by_new_dial' },
    ]);
    expect(calls.calls.snapshot()).toMatchObject([{ sessionId: 's2' }]);
  });

  test('a second dial from a surface whose first call is still live ends the first before the new one opens', async () => {
    await start();
    const first = await dial('s1');
    expect(geminis).toHaveLength(1);

    // No `resumes`, and the first call's connection is up: still one call per surface.
    const second = await dial('s2');
    expect(server!.sessionById('s1')).toBeUndefined();
    expect(server!.sessionById('s2')).toBeDefined();
    expect(server!.activeCount()).toBe(1);
    expect(ended).toEqual(['s1']);
    await io(() => first.closed);
    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);
    expect(geminis).toHaveLength(2);
    // The first provider conversation was closed; the second is the only live one.
    expect(calls.calls.snapshot()).toMatchObject([{ sessionId: 's2' }]);
  });

  test('the user ending the call ends it at once: it is not held', async () => {
    await start();
    const d = await dial('s1');
    d.ws.send(encodeAudio({ type: 'audio.session_end' }));
    await io(() => ended.length > 0);
    expect(ended).toEqual(['s1']);
    expect(server!.sessionById('s1')).toBeUndefined();
  });

  test('a redial that gets in before the host has judged the old line gone takes the session over', async () => {
    await start();
    const first = await dial('s1');
    const second = await dial('s2', 's1');
    expect(geminis).toHaveLength(1);
    expect(second.frames.some((f) => f.type === 'audio.state' && f.sessionId === 's1')).toBe(true);
    await io(() => first.closed);
    // The old connection closing is not a drop of the session it no longer carries.
    expect(server!.sessionById('s1')).toBeDefined();
    expect(ended).toEqual([]);
  });

  test('a held call is ended by the agent hanging up', async () => {
    await start();
    const first = await dial('s1');
    await stall(first, 5_000);
    server!.endSession('s1');
    expect(ended).toEqual(['s1']);
    expect(server!.sessionById('s1')).toBeUndefined();
  });
});
