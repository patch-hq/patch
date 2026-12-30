// The one owner of "the server asks a host and waits for its answer" (`host-asks.ts`, `peer-asks.ts`).

import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { createHostAsks } from '../src/host-asks.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type Skills = Extract<WireEvent, { type: 'patch.skills.response' }>;

function setup() {
  const link = new InProcessHostLink();
  link.addOnlineHost('h2');
  let n = 0;
  const logger = { warn: vi.fn() };
  const asks = createHostAsks({
    hostLink: link,
    idGenerator: () => `r${++n}`,
    logger,
    refuseAway: (hostId) => ({ error: 'host_offline', message: `${hostId} is away`, hostId }),
  });
  const skills = (peerId?: string, timeoutMs = 1_000) =>
    asks.ask({
      ...(peerId !== undefined ? { peerId } : {}),
      surfaceId: 's1',
      timeoutMs,
      frame: (requestId) => ({
        type: 'patch.skills.request',
        requestId,
        folder: '/f',
        hostId: peerId ?? 'd1',
      }),
    });
  const answer = (requestId: string, hostId: string, rest: Partial<Skills> = {}): WireEvent =>
    ({ type: 'patch.skills.response', requestId, hostId, ok: true, ...rest }) as WireEvent;
  return { link, asks, skills, answer, logger };
}

describe('asking a host', () => {
  it('settles with the answer of the host that was asked, and keeps nothing', async () => {
    const { link, asks, skills, answer } = setup();
    const pending = skills('h2');
    expect(asks.inFlight()).toBe(1);
    await link.emit(answer('r1', 'h2', { skills: ['a'] }), 'h2');
    const r = await pending;
    expect(r).toMatchObject({ kind: 'answer', peerId: 'h2' });
    expect(r.kind === 'answer' && r.answer.skills).toEqual(['a']);
    expect(asks.inFlight()).toBe(0);
  });

  it('ties the answer type to the request type', async () => {
    const { skills } = setup();
    const r = skills('h2');
    expectTypeOf(r).resolves.toMatchTypeOf<{ kind: string }>();
    const settled = await r.catch(() => undefined);
    void settled;
    type Answer = Extract<Awaited<ReturnType<typeof skills>>, { kind: 'answer' }>['answer'];
    expectTypeOf<Answer['type']>().toEqualTypeOf<'patch.skills.response'>();
  });

  it('ignores an answer from another host, and one with the wrong type, until the right one comes', async () => {
    const { link, asks, skills, answer, logger } = setup();
    const pending = skills('h2');
    await link.emit(answer('r1', 'd1'), 'd1');
    await link.emit(
      { type: 'patch.backends.response', requestId: 'r1', hostId: 'h2' } as WireEvent,
      'h2',
    );
    expect(asks.inFlight()).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r1', asked: 'h2', from: 'd1' }),
      expect.stringContaining('not asked'),
    );
    await link.emit(answer('r1', 'h2'), 'h2');
    expect(await pending).toMatchObject({ kind: 'answer' });
  });

  it('does not take an answer that says nobody sent it', async () => {
    const { link, asks, skills, answer } = setup();
    void skills('h2');
    link.injectHostEvent(answer('r1', 'h2'));
    expect(asks.inFlight()).toBe(1);
  });

  it('an unaddressed ask learns which host it went to, and only that host may answer', async () => {
    const { link, asks, skills, answer } = setup();
    const pending = skills();
    await link.emit(answer('r1', 'h2'), 'h2');
    expect(asks.inFlight()).toBe(1);
    await link.emit(answer('r1', 'd1'), 'd1');
    expect(await pending).toMatchObject({ kind: 'answer', peerId: 'd1' });
  });

  it('ignores a duplicate answer', async () => {
    const { link, asks, skills, answer } = setup();
    const pending = skills('h2');
    await link.emit(answer('r1', 'h2'), 'h2');
    await link.emit(answer('r1', 'h2'), 'h2');
    expect(await pending).toMatchObject({ kind: 'answer' });
    expect(asks.inFlight()).toBe(0);
  });

  it('is offline at once when the frame does not go, with nothing left waiting', async () => {
    const { link, asks, skills } = setup();
    link.reachable = false;
    expect(await skills('h2', 60_000)).toEqual({ kind: 'offline', peerId: 'h2' });
    // An unaddressed ask names the host the link resolved, so the refusal can say which host is away.
    expect(await skills(undefined, 60_000)).toEqual({ kind: 'offline', peerId: 'd1' });
    expect(asks.inFlight()).toBe(0);
  });

  it('is offline at once when the host it asked drops, and not for another host', async () => {
    const { link, asks, skills } = setup();
    const gone = skills('h2', 60_000);
    const stays = skills('d1', 60_000);
    link.dropOnlineHost('h2');
    expect(await gone).toEqual({ kind: 'offline', peerId: 'h2' });
    expect(asks.inFlight()).toBe(1);
    void stays;
  });

  it('is offline at once when the host is forgotten', async () => {
    const { link, asks, skills } = setup();
    const pending = skills('h2', 60_000);
    link.forget('h2');
    expect(await pending).toEqual({ kind: 'offline', peerId: 'h2' });
    expect(asks.inFlight()).toBe(0);
  });

  it('times out as the last resort, and ignores the answer that comes after', async () => {
    vi.useFakeTimers();
    try {
      const { link, asks, skills, answer } = setup();
      const pending = skills('h2', 5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toEqual({ kind: 'timeout', peerId: 'h2' });
      expect(asks.inFlight()).toBe(0);
      await link.emit(answer('r1', 'h2'), 'h2');
      expect(asks.inFlight()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('matches an answer given inside the send itself', async () => {
    const { link, asks, skills, answer } = setup();
    const sendTo = link.sendTo.bind(link);
    vi.spyOn(link, 'sendTo').mockImplementation((hostId, surfaceId, event) => {
      const went = sendTo(hostId, surfaceId, event);
      link.injectHostEvent(answer('r1', 'd1'));
      return went;
    });
    expect(await skills('d1')).toMatchObject({ kind: 'answer', peerId: 'd1' });
    expect(asks.inFlight()).toBe(0);
  });

  it('an unaddressed ask hears an answer given inside the send, and a host lost inside it', async () => {
    const { link, asks, skills, answer } = setup();
    const sendTo = link.sendTo.bind(link);
    const spy = vi.spyOn(link, 'sendTo').mockImplementation((hostId, surfaceId, event) => {
      const went = sendTo(hostId, surfaceId, event);
      link.injectHostEvent(answer('r1', 'd1'));
      return went;
    });
    expect(await skills()).toMatchObject({ kind: 'answer', peerId: 'd1' });
    spy.mockImplementation((hostId, surfaceId, event) => {
      const went = sendTo(hostId, surfaceId, event);
      link.dropOnlineHost('h2');
      return went;
    });
    expect(await skills('h2')).toEqual({ kind: 'offline', peerId: 'h2' });
    expect(asks.inFlight()).toBe(0);
  });

  it('says once, at warn, what it was and who, when an ask ends offline or in timeout', async () => {
    vi.useFakeTimers();
    try {
      const { link, skills, logger } = setup();
      const late = skills('h2', 5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      await late;
      link.reachable = false;
      await skills();
      expect(logger.warn.mock.calls).toEqual([
        [{ type: 'patch.skills.request', requestId: 'r1', peerId: 'h2' }, 'ask: timeout'],
        [{ type: 'patch.skills.request', requestId: 'r2', peerId: 'd1' }, 'ask: offline'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a send that throws reach the caller and leaves nothing waiting', async () => {
    const { link, asks, skills } = setup();
    vi.spyOn(link, 'sendTo').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(skills('h2')).rejects.toThrow('disk full');
    expect(asks.inFlight()).toBe(0);
  });

  it('holds thousands of asks on one listener per kind, and each settles on its own answer', async () => {
    const { link, asks, skills, answer } = setup();
    const count = 5_000;
    const handlers = vi.spyOn(link, 'onEvent');
    const all = Array.from({ length: count }, () => skills('h2', 60_000));
    expect(asks.inFlight()).toBe(count);
    expect(handlers).not.toHaveBeenCalled();
    for (let i = count; i >= 1; i--) await link.emit(answer(`r${i}`, 'h2'), 'h2');
    const results = await Promise.all(all);
    expect(results.every((r) => r.kind === 'answer')).toBe(true);
    expect(asks.inFlight()).toBe(0);
  });
});

describe('a streamed answer', () => {
  const speak = (
    asks: ReturnType<typeof setup>['asks'],
    onFrame: (seq: number) => boolean | void,
    extra = {},
  ) =>
    asks.ask({
      peerId: 'h2',
      surfaceId: 's1',
      timeoutMs: 1_000,
      frame: (requestId) =>
        ({
          type: 'patch.voice.direct_speak_request',
          requestId,
          chatId: 'c1',
          engine: 'elevenlabs',
          model: 'm',
          voice: 'v',
          sound: 'normal',
          text: 't',
          stream: true,
        }) as WireEvent as never,
      stream: { types: ['patch.voice.direct_speak_chunk'], onFrame: (f) => onFrame(f.seq) },
      ...extra,
    });
  const chunk = (requestId: string, seq: number): WireEvent =>
    ({ type: 'patch.voice.direct_speak_chunk', requestId, seq, pcmBase64: 'AA==' }) as WireEvent;
  const final = (requestId: string): WireEvent =>
    ({ type: 'patch.voice.direct_speak_response', requestId, ok: true }) as WireEvent;

  it("hands the asked host's declared frames over until the answer settles the ask", async () => {
    const { link, asks } = setup();
    const seen: number[] = [];
    const pending = speak(asks, (n) => void seen.push(n));
    await link.emit(chunk('r1', 0), 'h2');
    await link.emit(chunk('r1', 1), 'd1');
    await link.emit(chunk('r1', 1), 'h2');
    await link.emit(final('r1'), 'h2');
    await link.emit(chunk('r1', 2), 'h2');
    expect(await pending).toMatchObject({ kind: 'answer' });
    expect(seen).toEqual([0, 1]);
    expect(asks.inFlight()).toBe(0);
  });

  it('settles with the frame the handler calls final as the answer', async () => {
    const { link, asks } = setup();
    const seen: number[] = [];
    const pending = speak(asks, (n) => (seen.push(n), n === 1));
    await link.emit(chunk('r1', 0), 'h2');
    expect(asks.inFlight()).toBe(1);
    await link.emit(chunk('r1', 1), 'h2');
    expect(await pending).toMatchObject({
      kind: 'answer',
      peerId: 'h2',
      answer: { type: 'patch.voice.direct_speak_chunk', seq: 1 },
    });
    await link.emit(chunk('r1', 2), 'h2');
    expect(seen).toEqual([0, 1]);
    expect(asks.inFlight()).toBe(0);
  });

  it('leaves nothing waiting or timed when the handler drops the ask', async () => {
    vi.useFakeTimers();
    try {
      const { link, asks, logger } = setup();
      const abort = new AbortController();
      const pending = speak(asks, () => abort.abort(new Error('too much')), {
        signal: abort.signal,
      });
      const rejected = expect(pending).rejects.toThrow('too much');
      await link.emit(chunk('r1', 0), 'h2');
      await rejected;
      expect(asks.inFlight()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(logger.warn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts the time the host may stay silent from its last frame', async () => {
    vi.useFakeTimers();
    try {
      const { link, asks } = setup();
      const pending = speak(asks, () => {});
      await vi.advanceTimersByTimeAsync(900);
      await link.emit(chunk('r1', 0), 'h2');
      await vi.advanceTimersByTimeAsync(900);
      expect(asks.inFlight()).toBe(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(await pending).toMatchObject({ kind: 'timeout', peerId: 'h2' });
      expect(asks.inFlight()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('an ask the caller drops', () => {
  it("ends at once with the signal's reason, logs nothing, and leaves nothing waiting", async () => {
    vi.useFakeTimers();
    try {
      const { link, asks, answer, logger } = setup();
      const abort = new AbortController();
      const pending = asks.ask({
        peerId: 'h2',
        surfaceId: 's1',
        timeoutMs: 1_000,
        signal: abort.signal,
        frame: (requestId) => ({
          type: 'patch.skills.request',
          requestId,
          folder: '/f',
          hostId: 'h2',
        }),
      });
      const rejected = expect(pending).rejects.toThrow('hung up');
      abort.abort(new Error('hung up'));
      await rejected;
      expect(asks.inFlight()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      await link.emit(answer('r1', 'h2'), 'h2');
      expect(logger.warn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not sent at all when the signal is already aborted', async () => {
    const { link, asks } = setup();
    const abort = new AbortController();
    abort.abort(new Error('gone'));
    await expect(
      asks.ask({
        peerId: 'h2',
        surfaceId: 's1',
        timeoutMs: 1_000,
        signal: abort.signal,
        frame: (requestId) => ({
          type: 'patch.skills.request',
          requestId,
          folder: '/f',
          hostId: 'h2',
        }),
      }),
    ).rejects.toThrow('gone');
    expect(asks.inFlight()).toBe(0);
    expect(link.sent).toHaveLength(0);
  });
});

describe('what a route sends in place of an answer', () => {
  const words = { what: 'skills error', statuses: { folder_not_found: 404 } };

  it('is the answer when there is nothing to refuse', () => {
    const { asks } = setup();
    const answer = { type: 'patch.skills.response', ok: true } as unknown as Skills;
    expect(asks.unwrap({ kind: 'answer', answer, peerId: 'h2' }, words)).toEqual({ answer });
  });

  it('is 503 with the away wording for offline, and 504 for a timeout', () => {
    const { asks } = setup();
    expect(asks.unwrap({ kind: 'offline', peerId: 'h2' })).toEqual({
      status: 503,
      refusal: { error: 'host_offline', message: 'h2 is away', hostId: 'h2' },
    });
    expect(asks.unwrap({ kind: 'offline', peerId: null })).toMatchObject({
      status: 503,
      refusal: { error: 'host_offline' },
    });
    expect(asks.unwrap({ kind: 'timeout', peerId: 'h2' })).toEqual({
      status: 504,
      refusal: { error: 'daemon_timeout' },
    });
    expect(
      asks.unwrap(
        { kind: 'timeout', peerId: 'h2' },
        { what: 'x', timeout: { status: 424, message: 'late' } },
      ),
    ).toEqual({ status: 424, refusal: { error: 'daemon_timeout', message: 'late' } });
  });

  it('maps a host refusal by its code, with 502 for a code the route does not name', () => {
    const { asks } = setup();
    const refused = (error?: { code: string; message: string }) =>
      ({
        kind: 'answer',
        peerId: 'h2',
        answer: { ok: false, ...(error ? { error } : {}) },
      }) as never;
    expect(
      asks.unwrap(refused({ code: 'folder_not_found', message: 'no such folder' }), words),
    ).toEqual({
      status: 404,
      refusal: { error: 'folder_not_found', message: 'no such folder' },
    });
    expect(asks.unwrap(refused({ code: 'boom', message: 'bad' }), words)).toMatchObject({
      status: 502,
    });
    expect(asks.unwrap(refused(), words)).toEqual({
      status: 502,
      refusal: { error: 'internal', message: 'skills error' },
    });
  });

  it('passes on only error and message, and the fields the route names', () => {
    const { asks } = setup();
    const refused = {
      kind: 'answer',
      peerId: 'h2',
      answer: {
        ok: false,
        error: { code: 'boom', message: 'bad', retryAfterMs: 5, hostId: 'x', secret: 1 },
      },
    } as never;
    expect(asks.unwrap(refused, words)).toEqual({
      status: 502,
      refusal: { error: 'boom', message: 'bad' },
    });
    expect(asks.unwrap(refused, { ...words, keep: ['retryAfterMs', 'absent'] })).toEqual({
      status: 502,
      refusal: { error: 'boom', message: 'bad', retryAfterMs: 5 },
    });
  });

  it('does not let a kept field replace error or message', () => {
    const { asks } = setup();
    const refused = {
      kind: 'answer',
      peerId: 'h2',
      answer: { ok: false, error: { code: 'boom', message: 'bad' } },
    } as never;
    expect(asks.unwrap(refused, { ...words, keep: ['error', 'message'] })).toEqual({
      status: 502,
      refusal: { error: 'boom', message: 'bad' },
    });
  });
});
