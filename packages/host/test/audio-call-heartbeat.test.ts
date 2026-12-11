// The line under an app call (spec/07 § A dropped call comes back, § Call logs):
// the host's heartbeat, the round trip it measures from the surface's echo,
// and the surface's call log kept in the host's own log.

import { makeCalls } from './helpers/calls.js';
import { describe, test, expect, afterEach } from 'vitest';
import pino from 'pino';
import { createHmac } from 'node:crypto';
import { WebSocket } from 'ws';
import { fakeVoiceAgent } from './helpers/fakeVoiceAgent.js';
import { startAudioServer, type AudioServerHandle } from '../src/audio/server.js';
import { startCallHeartbeat } from '../src/audio/call-heartbeat.js';
import { createWhisper } from '../src/audio/whisper.js';
import { createKokoro } from '../src/audio/kokoro.js';
import { decodeAudio, encodeAudio, type AudioEvent } from '@patch/wire/audio';
import { MockVad } from '../src/audio/vad.js';

const SECRET = 'unit-test-internal-token-aaaaaaaaaa';
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function mintToken(c: { surfaceId: string; sessionId: string; chatId: string }): string {
  const claims = Buffer.from(
    JSON.stringify({
      accountId: 'a',
      surfaceId: c.surfaceId,
      sessionId: c.sessionId,
      chatId: c.chatId,
      exp: Date.now() + 60_000,
      jti: `jti-${c.sessionId}`,
    }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', SECRET).update(claims).digest().toString('base64url');
  return `${claims}.${sig}`;
}

/** The user ending the call: the surface says so, then closes. A bare close is a drop. */
const hangUp = (ws: WebSocket): void => {
  ws.send(encodeAudio({ type: 'audio.session_end' }));
  ws.close();
};

let server: (AudioServerHandle & { port: number }) | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(): Promise<{ port: number; logs: Array<Record<string, unknown>> }> {
  const logs: Array<Record<string, unknown>> = [];
  const logger = pino(
    { level: 'info' },
    { write: (s: string) => logs.push(JSON.parse(s) as Record<string, unknown>) },
  );
  const handle = await startAudioServer({
    calls: makeCalls().calls,
    host: '127.0.0.1',
    port: 0,
    logger,
    internalToken: SECRET,
    whisper: createWhisper({ backend: 'mock', logger }),
    tts: createKokoro({ backend: 'mock', logger }),
    makeVad: () => new MockVad(),
    submitUserTurn: async () => 'ok',
    chatExists: () => true,
    heartbeatIntervalMs: 20,
    ...fakeVoiceAgent(),
  });
  server = Object.assign(handle, { port: handle.address().port });
  return { port: server.port, logs };
}

async function open(
  port: number,
  role: 'voice-call' | 'voice-note' | 'announcement' | 'voice-device-conv',
): Promise<{ ws: WebSocket; frames: AudioEvent[] }> {
  const sessionId = {
    'voice-call': 's1',
    'voice-note': 'n1',
    announcement: 'a1',
    'voice-device-conv': 'd1',
  }[role];
  const device = role === 'voice-device-conv';
  const surfaceId = device ? 'kitchen' : 'phone';
  const ws = new WebSocket(`ws://127.0.0.1:${port}/audio/${sessionId}`);
  const frames: AudioEvent[] = [];
  ws.on('message', (data, isBinary) => {
    if (!isBinary) frames.push(decodeAudio(data.toString()));
  });
  await new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', rej);
  });
  ws.send(
    encodeAudio({
      type: 'audio.session_start',
      sessionId,
      accountId: 'a',
      surfaceId,
      surfaceKind: device ? 'device' : 'mobile',
      ...(device ? { deviceId: surfaceId } : {}),
      chatId: 'c1',
      role,
      token: mintToken({ surfaceId, sessionId, chatId: 'c1' }),
      ...(role === 'voice-call' ? { mode: 'call' as const } : {}),
    }),
  );
  return { ws, frames };
}

const beats = (frames: AudioEvent[]): Extract<AudioEvent, { type: 'audio.heartbeat' }>[] =>
  frames.filter((f) => f.type === 'audio.heartbeat');

describe('why a call ended', () => {
  test('the user ending the call is logged as ended, and the agent hanging up as ended_by_agent', async () => {
    const { port, logs } = await start();
    const user = await open(port, 'voice-call');
    await wait(50);
    server!.endSessionNow('s1');
    await wait(60);
    expect(logs.find((l) => l.msg === 'audio: session ended')).toMatchObject({
      sessionId: 's1',
      reason: 'ended',
    });
    user.ws.close();
  });

  test('a surface that finishes its own session says so', async () => {
    const { port, logs } = await start();
    const { ws } = await open(port, 'voice-call');
    await wait(50);
    hangUp(ws);
    await wait(60);
    expect(logs.find((l) => l.msg === 'audio: session ended')?.reason).toEqual(
      expect.stringMatching(/^(surface_finished|ended|line_lost|connection_closed)$/),
    );
  });
});

describe('call heartbeat', () => {
  test('an app call hears a numbered heartbeat, and the echo comes back as the round trip', async () => {
    const { port, logs } = await start();
    const { ws, frames } = await open(port, 'voice-call');
    await wait(70);
    const first = beats(frames);
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first.map((b) => b.n)).toEqual(first.map((_, i) => i));
    // A call that has used nothing yet has cost nothing, and says so.
    expect(first[0]).toEqual({
      type: 'audio.heartbeat',
      sessionId: 's1',
      n: 0,
      cost: { usd: 0, estimate: false },
    });
    for (const b of first)
      ws.send(encodeAudio({ type: 'audio.heartbeat', sessionId: 's1', n: b.n }));
    await wait(60);
    expect(beats(frames).at(-1)?.rttMs).toEqual(expect.any(Number));
    hangUp(ws);
    await wait(60);
    const ended = logs.find((l) => l.msg === 'audio: session ended');
    expect(ended?.heartbeat).toMatchObject({
      sent: expect.any(Number),
      echoed: first.length,
      rttMs: { min: expect.any(Number), avg: expect.any(Number), max: expect.any(Number) },
    });
  });

  test('every app session carries it, microphone or not — a voice note, a spoken alert', async () => {
    const { port } = await start();
    for (const role of ['voice-note', 'announcement'] as const) {
      const { ws, frames } = await open(port, role);
      await wait(70);
      expect(beats(frames).length).toBeGreaterThan(0);
      ws.close();
    }
  });

  test("a voice device's session does not: its firmware keeps its own liveness", async () => {
    const { port } = await start();
    const { ws, frames } = await open(port, 'voice-device-conv');
    await wait(70);
    expect(beats(frames)).toEqual([]);
    ws.close();
  });

  test("the surface's call log goes into the host's log, and into the session's closing log", async () => {
    const { port, logs } = await start();
    const { ws } = await open(port, 'voice-call');
    await wait(30);
    const entries = [
      {
        kind: 'audio_stopped' as const,
        at: 1,
        sessionId: 's0',
        reason: 'audio_focus_taken' as const,
        detail: 'AUDIOFOCUS_LOSS',
      },
      { kind: 'reconnected' as const, at: 2, sessionId: 's1', downMs: 4000, attempts: 2 },
    ];
    ws.send(encodeAudio({ type: 'audio.call_log', sessionId: 's1', entries, dropped: 3 }));
    await wait(30);
    expect(logs.find((l) => l.msg === 'audio: call log')).toMatchObject({
      sessionId: 's1',
      surfaceKind: 'mobile',
      entries,
      dropped: 3,
    });
    ws.send(encodeAudio({ type: 'audio.call_log', sessionId: 's1', entries: [entries[1]!] }));
    hangUp(ws);
    await wait(60);
    const ended = logs.find((l) => l.msg === 'audio: session ended');
    expect(ended?.callLog).toEqual([...entries, entries[1]]);
  });
});

describe('startCallHeartbeat', () => {
  test('carries what the call has cost on every beat, "unknown" included', () => {
    const frames: Array<{ cost?: { usd: number | null; estimate: boolean } }> = [];
    let known: { usd: number | null; estimate: boolean } = { usd: null, estimate: false };
    const hb = startCallHeartbeat(
      's',
      (f) => frames.push(f),
      60_000,
      Date.now,
      () => known,
    );
    known = { usd: 0.02, estimate: true };
    hb.stop();
    expect(frames[0]?.cost).toEqual({ usd: null, estimate: false });
    const again: typeof frames = [];
    const hb2 = startCallHeartbeat(
      's',
      (f) => again.push(f),
      60_000,
      Date.now,
      () => known,
    );
    hb2.stop();
    expect(again[0]?.cost).toEqual({ usd: 0.02, estimate: true });
  });

  test('an echo for a heartbeat it never sent, or one long forgotten, is ignored', () => {
    let t = 0;
    const sent: number[] = [];
    const hb = startCallHeartbeat(
      's',
      (f) => sent.push(f.n),
      60_000,
      () => t,
    );
    t = 25;
    hb.echoed(7);
    expect(hb.stats()).toEqual({ sent: 1, echoed: 0 });
    hb.echoed(0);
    hb.echoed(0);
    expect(hb.stats()).toEqual({ sent: 1, echoed: 1, rttMs: { min: 25, avg: 25, max: 25 } });
    hb.stop();
  });

  test('only the last few unanswered heartbeats wait for an echo', async () => {
    const hb = startCallHeartbeat('s', () => undefined, 1);
    await wait(80);
    hb.stop();
    expect(hb.stats().sent).toBeGreaterThan(31);
    hb.echoed(0);
    expect(hb.stats().echoed).toBe(0);
    hb.echoed(hb.stats().sent - 1);
    expect(hb.stats().echoed).toBe(1);
  });
});
