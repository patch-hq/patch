// A direct call's Deepgram Flux stream on the host (spec/07 § Direct calls): the
// microphone goes to Deepgram on the account's key, Flux's own events come back,
// and every failure is answered with its reason.
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  fluxTurnEvent,
  handleFluxAudio,
  handleFluxClose,
  handleFluxOpen,
  type FluxSocket,
} from '../src/audio/direct-flux.js';

const logger = { warn: vi.fn(), info: vi.fn() };

class FakeSocket extends EventEmitter {
  sent: Array<string | Uint8Array> = [];
  closed = false;
  terminated = false;
  send(d: string | Uint8Array): void {
    this.sent.push(d);
  }
  close(): void {
    this.closed = true;
  }
  terminate(): void {
    this.terminated = true;
  }
}

async function open(requestId: string, over: { key?: string | undefined; model?: string } = {}) {
  const socket = new FakeSocket();
  let url = '';
  let headers: Record<string, string> = {};
  const out: WireEvent[] = [];
  await handleFluxOpen(
    {
      type: 'patch.voice.direct_flux_open',
      requestId,
      chatId: 'c1',
      model: over.model ?? 'flux-general-en',
      eotThreshold: 0.8,
      eagerEotThreshold: 0.5,
      eotTimeoutMs: 6000,
    },
    {
      key: () => ('key' in over ? over.key : 'dg-key'),
      connect: (u, h) => {
        url = u;
        headers = h;
        return socket as unknown as FluxSocket;
      },
      pingMs: 10_000,
      logger,
    },
    (e) => out.push(e),
  );
  const audio = (seq: number, bytes = 3200) =>
    handleFluxAudio(
      {
        type: 'patch.voice.direct_flux_audio',
        requestId,
        chatId: 'c1',
        seq,
        pcmBase64: Buffer.alloc(bytes, 1).toString('base64'),
      },
      { logger },
      (e) => out.push(e),
    );
  return { socket, out, audio, url: () => url, headers: () => headers };
}

describe('Flux on the host', () => {
  it('connects to Flux with the key and every end-of-turn parameter as set', async () => {
    const f = await open('r1');
    const u = new URL(f.url());
    expect(u.origin + u.pathname).toBe('wss://api.deepgram.com/v2/listen');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      model: 'flux-general-en',
      encoding: 'linear16',
      sample_rate: '16000',
      eot_threshold: '0.8',
      eot_timeout_ms: '6000',
      eager_eot_threshold: '0.5',
    });
    expect(f.headers()).toEqual({ Authorization: 'Token dg-key' });
    handleFluxClose({ type: 'patch.voice.direct_flux_close', requestId: 'r1', chatId: 'c1' });
  });

  it('holds audio until Deepgram is open, then sends it in order', async () => {
    const f = await open('r2');
    f.audio(0);
    expect(f.socket.sent).toHaveLength(0);
    f.socket.emit('open');
    expect(f.socket.sent).toHaveLength(1);
    f.audio(1);
    expect(f.socket.sent).toHaveLength(2);
    handleFluxClose({ type: 'patch.voice.direct_flux_close', requestId: 'r2', chatId: 'c1' });
  });

  it("relays Flux's events and prices the end of turn by the audio streamed", async () => {
    const f = await open('r3');
    f.socket.emit('open');
    f.audio(0, 16000 * 2 * 60);
    f.socket.emit('message', Buffer.from(JSON.stringify({ type: 'Connected' })), false);
    f.socket.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'TurnInfo',
          event: 'EndOfTurn',
          turn_index: 2,
          audio_window_end: '61.5',
          transcript: 'hello there',
          words: [
            { word: 'hello', start: 60, end: 60.4 },
            { word: 'there', start: 60.5, end: 61 },
          ],
          end_of_turn_confidence: '0.91',
          trigger: 'model',
        }),
      ),
      false,
    );
    const events = f.out.map((e) => (e as { event: unknown }).event);
    expect(events[0]).toEqual({ kind: 'ready' });
    expect(events[1]).toMatchObject({
      kind: 'end',
      turnIndex: 2,
      transcript: 'hello there',
      windowEnd: 61.5,
      lastWordEnd: 61,
      confidence: 0.91,
      trigger: 'model',
    });
    // One minute of Flux English at $0.0065.
    expect((events[1] as { costUsd: number }).costUsd).toBeCloseTo(0.0065, 6);
    handleFluxClose({ type: 'patch.voice.direct_flux_close', requestId: 'r3', chatId: 'c1' });
  });

  it('maps every turn event', async () => {
    const kinds = ['StartOfTurn', 'Update', 'EagerEndOfTurn', 'TurnResumed', 'EndOfTurn'].map(
      (event) =>
        (
          fluxTurnEvent({ type: 'TurnInfo', event, transcript: '', words: [] }, () => null) as {
            kind: string;
          }
        ).kind,
    );
    expect(kinds).toEqual(['start', 'update', 'eager', 'resumed', 'end']);
    expect(fluxTurnEvent({ type: 'Connected' }, () => null)).toBeNull();
  });

  it('a device hanging up tells Flux to close the stream and closes it', async () => {
    const f = await open('r4');
    f.socket.emit('open');
    handleFluxClose({ type: 'patch.voice.direct_flux_close', requestId: 'r4', chatId: 'c1' });
    expect(f.socket.sent).toContain(JSON.stringify({ type: 'CloseStream' }));
    expect(f.socket.closed).toBe(true);
    // Its own close is not a failure.
    f.socket.emit('close', 1000, Buffer.alloc(0));
    expect(f.out.some((e) => e.type === 'patch.voice.direct_flux_closed')).toBe(false);
  });

  it('no Deepgram key is a plain refusal that is not worth retrying', async () => {
    const f = await open('r5', { key: undefined });
    expect(f.out).toEqual([
      expect.objectContaining({
        type: 'patch.voice.direct_flux_closed',
        ok: false,
        retryable: false,
        error: expect.objectContaining({ code: 'key_missing' }),
      }),
    ]);
  });

  it('a refused upgrade says why: the key is refused, out of credit', async () => {
    for (const [status, reason, retryable] of [
      [401, 'the key was refused', false],
      [402, 'out of credit', false],
      [503, 'not answering (HTTP 503)', true],
    ] as const) {
      const f = await open(`r6-${status}`);
      const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: object };
      res.statusCode = status;
      res.headers = {};
      f.socket.emit('unexpected-response', {}, res);
      res.emit('data', Buffer.from(JSON.stringify({ err_msg: 'x' })));
      res.emit('end');
      const closed = f.out.at(-1) as Extract<WireEvent, { type: 'patch.voice.direct_flux_closed' }>;
      expect(closed.ok).toBe(false);
      expect(closed.error?.message).toContain(status === 402 ? 'credit' : reason.split(' ')[0]!);
      expect(closed.retryable).toBe(retryable);
    }
  });

  it('Flux dropping the connection is a retryable failure naming the code', async () => {
    const f = await open('r7');
    f.socket.emit('open');
    f.socket.emit('close', 1011, Buffer.alloc(0));
    const closed = f.out.at(-1) as Extract<WireEvent, { type: 'patch.voice.direct_flux_closed' }>;
    expect(closed).toMatchObject({ ok: false, retryable: true });
    expect(closed.error?.message).toBe('Deepgram closed the stream (code 1011)');
  });

  it("a Flux error is passed on, and a bad key's is not retryable", async () => {
    const f = await open('r8');
    f.socket.emit('open');
    f.socket.emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'Error', code: 'UNAUTHORIZED', description: 'bad key' })),
      false,
    );
    expect(f.out.at(-1)).toMatchObject({
      ok: false,
      retryable: false,
      error: { message: 'bad key' },
    });
  });

  it('audio out of order fails the stream instead of sending a gap', async () => {
    const f = await open('r9');
    f.socket.emit('open');
    f.audio(0);
    f.audio(2);
    expect(f.socket.terminated).toBe(true);
    expect(f.out.at(-1)).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});
