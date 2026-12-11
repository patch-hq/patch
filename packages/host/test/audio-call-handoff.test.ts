// A call moving between devices (spec/07 § A call can move between devices):
// the host keeps each call as a record, and a session opened with `takeOver`
// moves the chat's call to the new surface and closes the old session.

import { describe, test, expect, afterEach } from 'vitest';
import pino from 'pino';
import { createHmac } from 'node:crypto';
import { WebSocket } from 'ws';
import { fakeVoiceAgent } from './helpers/fakeVoiceAgent.js';
import { makeCalls } from './helpers/calls.js';
import { startAudioServer, type AudioServerHandle } from '../src/audio/server.js';
import { createWhisper } from '../src/audio/whisper.js';
import { createKokoro } from '../src/audio/kokoro.js';
import { encodeAudio } from '@patch/wire/audio';
import { MockVad } from '../src/audio/vad.js';

const SECRET = 'unit-test-internal-token-aaaaaaaaaa';
const logger = pino({ level: 'silent' });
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

type Calls = ReturnType<typeof makeCalls>;

async function start(calls: Calls): Promise<AudioServerHandle & { port: number }> {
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
    calls: calls.calls,
    ...fakeVoiceAgent(),
  });
  calls.attach(handle);
  server = Object.assign(handle, { port: handle.address().port });
  return server;
}

async function openCall(
  port: number,
  o: {
    sessionId: string;
    surfaceId: string;
    chatId: string;
    takeOver?: boolean;
    resumes?: string;
    kind?: 'web' | 'mobile';
  },
): Promise<{ ws: WebSocket; closed: Promise<string> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/audio/${o.sessionId}`);
  await new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', rej);
  });
  const closed = new Promise<string>((res) =>
    ws.once('close', (_c, reason) => res(reason.toString())),
  );
  ws.send(
    encodeAudio({
      type: 'audio.session_start',
      sessionId: o.sessionId,
      accountId: 'a',
      surfaceId: o.surfaceId,
      surfaceKind: o.kind ?? 'web',
      chatId: o.chatId,
      role: 'voice-call',
      token: mintToken(o),
      mode: 'call',
      ...(o.takeOver ? { takeOver: true } : {}),
      ...(o.resumes !== undefined ? { resumes: o.resumes } : {}),
    }),
  );
  return { ws, closed };
}

describe('call handoff', () => {
  test('a call is recorded as it opens and ends', async () => {
    const calls = makeCalls();
    const s = await start(calls);
    const a = await openCall(s.port, {
      sessionId: 's1',
      surfaceId: 'phone',
      chatId: 'c1',
      kind: 'mobile',
    });
    await wait(60);
    expect(calls.calls.snapshot()).toMatchObject([
      { kind: 'agent', surfaceId: 'phone', surfaceKind: 'mobile', chatId: 'c1', sessionId: 's1' },
    ]);
    hangUp(a.ws);
    await wait(60);
    expect(calls.calls.snapshot()).toEqual([]);
    expect(calls.records.at(-1)).toMatchObject({ state: 'ended', endReason: 'surface_finished' });
  });

  test('an attempt to resume a call that is over ends the dial: no new session is opened', async () => {
    const calls = makeCalls();
    const s = await start(calls);
    const first = await openCall(s.port, {
      sessionId: 's1',
      surfaceId: 'phone',
      chatId: 'c1',
      kind: 'mobile',
    });
    await wait(60);
    hangUp(first.ws);
    await wait(60);
    const again = await openCall(s.port, {
      sessionId: 's2',
      surfaceId: 'phone',
      chatId: 'c1',
      kind: 'mobile',
      resumes: 's1',
    });
    expect(await again.closed).toBe('ended_by_agent');
    expect(s.sessionById('s2')).toBeUndefined();
  });

  test("takeOver moves the chat's call to the new surface and closes the old session as transferred", async () => {
    const calls = makeCalls();
    const s = await start(calls);
    const phone = await openCall(s.port, {
      sessionId: 's1',
      surfaceId: 'phone',
      chatId: 'c1',
      kind: 'mobile',
    });
    const other = await openCall(s.port, { sessionId: 's3', surfaceId: 'tablet', chatId: 'c2' });
    await wait(60);
    const callId = calls.calls.snapshot().find((r) => r.chatId === 'c1')!.callId;
    const web = await openCall(s.port, {
      sessionId: 's2',
      surfaceId: 'web',
      chatId: 'c1',
      takeOver: true,
    });
    expect(await phone.closed).toBe('transferred');
    await wait(60);
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
    expect(web.ws.readyState).toBe(WebSocket.OPEN);
    expect(calls.calls.get(callId)).toMatchObject({ surfaceId: 'web', sessionId: 's2' });
    expect(calls.calls.snapshot().filter((r) => r.chatId === 'c1')).toHaveLength(1);
  });

  test("endOpenCall with no goodbye hangs up the chat's call from elsewhere, and only that one", async () => {
    const calls = makeCalls();
    const s = await start(calls);
    const phone = await openCall(s.port, {
      sessionId: 's1',
      surfaceId: 'phone',
      chatId: 'c1',
      kind: 'mobile',
    });
    const other = await openCall(s.port, { sessionId: 's3', surfaceId: 'tablet', chatId: 'c2' });
    await wait(60);
    expect(await s.endOpenCall('c1')).toBe(true);
    expect(await phone.closed).toBe('ended_by_agent');
    await wait(60);
    expect(other.ws.readyState).toBe(WebSocket.OPEN);
    expect(calls.calls.snapshot().map((r) => r.chatId)).toEqual(['c2']);
    expect(await s.endOpenCall('c1')).toBe(false);
  });

  test('openCallIdsOn names the app calls open on a chat', async () => {
    const s = await start(makeCalls());
    await openCall(s.port, { sessionId: 's1', surfaceId: 'phone', chatId: 'c1', kind: 'mobile' });
    await openCall(s.port, { sessionId: 's3', surfaceId: 'tablet', chatId: 'c2' });
    await wait(60);
    expect(s.openCallIdsOn('c1')).toEqual(['s1']);
    expect(s.openCallIdsOn('nowhere')).toEqual([]);
  });

  test('without takeOver a second call on the chat leaves the first alone', async () => {
    const calls = makeCalls();
    const s = await start(calls);
    const phone = await openCall(s.port, {
      sessionId: 's1',
      surfaceId: 'phone',
      chatId: 'c1',
      kind: 'mobile',
    });
    await wait(60);
    await openCall(s.port, { sessionId: 's2', surfaceId: 'web', chatId: 'c1' });
    await wait(60);
    expect(phone.ws.readyState).toBe(WebSocket.OPEN);
  });
});
