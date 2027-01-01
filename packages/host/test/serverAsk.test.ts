import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_CALLER_ID, type WireEvent } from '@patch/wire';
import pino from 'pino';
import { FrameRouter } from '../src/link/router.js';
import { createServerAsk } from '../src/serverAsk.js';
import { serverAsksRig } from './helpers/server-asks.js';

class Refused extends Error {}

function harness(online = true) {
  const { asks, sent } = serverAsksRig({ online });
  const ask = createServerAsk({ asks, refusal: (m) => new Refused(m) });
  // Replies reach the asks the way the link delivers them: through the router and the owner's frames.
  const router = new FrameRouter('h1', pino({ level: 'silent' }), () => undefined);
  router.attach({ open: asks.frames, hostScoped: {} });
  const deliver = (event: WireEvent) => router.route(event, () => undefined);
  return { ask, sent, deliver };
}

const idOf = (event: WireEvent | undefined): string => (event as { requestId: string }).requestId;
const search = (requestId: string | undefined, sourceChatId: string, tag: string, more = {}) =>
  ({
    type: 'patch.search_chats.response',
    sourceChatId,
    requestId,
    results: [],
    tag,
    ...more,
  }) as unknown as WireEvent;
const page = (requestId: string | undefined, chatIds: string[], next?: string) =>
  ({
    type: 'patch.list_chats.response',
    sourceChatId: 'c1',
    ...(requestId === undefined ? {} : { requestId }),
    chatCount: chatIds.length,
    chats: chatIds.map((chatId) => ({ chatId })),
    ...(next === undefined ? {} : { next }),
  }) as unknown as WireEvent;

describe('serverAsk', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('throws offline without sending', async () => {
    const { ask, sent } = harness(false);
    await expect(ask.searchChats('c1', 'q', undefined, {})).rejects.toThrow(
      'server link is offline',
    );
    expect(sent).toEqual([]);
  });

  it('gives each ask of a chat its own answer, whatever order they come in', async () => {
    const { ask, sent, deliver } = harness();
    const first = ask.searchChats('c1', 'a', undefined, {});
    const second = ask.searchChats('c1', 'b', undefined, {});
    await deliver(search(idOf(sent[1]), 'c1', 'two'));
    await deliver(search(idOf(sent[0]), 'c1', 'one'));
    expect(await first).toMatchObject({ tag: 'one' });
    expect(await second).toMatchObject({ tag: 'two' });
  });

  it('times out only the ask that expired, with its own message', async () => {
    const { ask } = harness();
    const list = ask.accountChats('c1');
    const listErr = expect(list).rejects.toThrow(
      'listing chats: the server did not answer within 10s',
    );
    await vi.advanceTimersByTimeAsync(10_001);
    await listErr;
    const act = ask.activity('c1', { since: 0, until: 1 }, {});
    const actErr = expect(act).rejects.toThrow(
      'patch_activity: the server did not answer within 45s',
    );
    // One more ms: the verdict comes a loop turn after the timer, once the sockets have been read.
    await vi.advanceTimersByTimeAsync(45_001);
    await actErr;
  });

  it('a timed-out ask does not swallow the next reply', async () => {
    const { ask, sent, deliver } = harness();
    const staleErr = expect(ask.searchChats('c1', 'a', undefined, {})).rejects.toThrow(
      'within 30s',
    );
    await vi.advanceTimersByTimeAsync(30_001);
    await staleErr;
    const fresh = ask.searchChats('c1', 'b', undefined, {});
    await deliver(search(idOf(sent[1]), 'c1', 'fresh'));
    expect(await fresh).toMatchObject({ tag: 'fresh' });
  });

  it('asks for every page of a list under one approval, and says a person may be asked', async () => {
    const { ask, sent, deliver } = harness();
    const p = ask.accountChats('c1', 'all', { approvalId: 'a1' });
    const asked = { type: 'patch.list_chats.request', scope: 'all', limit: 500 };
    const approved = { mayAsk: true, approvalId: 'a1' };
    expect(sent[0]).toMatchObject({ ...asked, ...approved, sourceChatId: 'c1' });
    expect(sent[0]).not.toHaveProperty('cursor');
    await deliver(page(idOf(sent[0]), ['a'], 'page-2'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent[1]).toMatchObject({ ...asked, ...approved, cursor: 'page-2' });
    await deliver(page(idOf(sent[1]), ['b']));
    expect((await p).map((c) => c.chatId)).toEqual(['a', 'b']);
  });

  it('without leave to ask, says so by not asking', async () => {
    const { ask, sent, deliver } = harness();
    const p = ask.accountChats('c1', 'open');
    expect(sent[0]).not.toHaveProperty('mayAsk');
    await deliver(page(idOf(sent[0]), []));
    expect(await p).toEqual([]);
  });

  it('throws what the gate waits on when the server asks a person', async () => {
    const { ask, sent, deliver } = harness();
    const p = expect(ask.searchChats('c1', 'q', undefined, {})).rejects.toMatchObject({
      status: 403,
    });
    const access = { error: 'approval_signed_out', message: 'off' };
    await deliver(search(idOf(sent[0]), 'c1', 'x', { access }));
    await p;
  });

  it('a server too old to say what it left out is not taken at its word, except by a person or a lookup', async () => {
    const { ask, deliver } = harness();
    const short = expect(ask.accountChats('c1', 'all', {})).rejects.toThrow('needs updating');
    await deliver(page(undefined, ['c1']));
    await short;
    const lookup = ask.accountChats('c1', 'all');
    await deliver(page(undefined, ['c1']));
    expect(await lookup).toHaveLength(1);
    const person = ask.searchChats(HOST_CALLER_ID, 'q', undefined, {});
    await deliver(search(undefined, HOST_CALLER_ID, 'every'));
    expect(await person).toMatchObject({ tag: 'every' });
  });

  it('matches timers answers by requestId and turns a refusal into the injected error', async () => {
    const { ask, sent, deliver } = harness();
    const ok = ask.timers({ action: 'list' } as never);
    const refused = ask.timers({ action: 'list' } as never);
    const [a, b] = sent as Array<{ requestId: string }>;
    const refusedErr = expect(refused).rejects.toBeInstanceOf(Refused);
    await deliver({
      type: 'timers.response',
      requestId: b!.requestId,
      ok: false,
      message: 'no timer',
    } as WireEvent);
    await deliver({
      type: 'timers.response',
      requestId: a!.requestId,
      ok: true,
      message: 'done',
    } as WireEvent);
    expect(await ok).toBe('done');
    await refusedErr;
  });

  it('reports offline timers in the voice-facing wording', async () => {
    const { ask } = harness(false);
    await expect(ask.screens({} as never)).rejects.toThrow(
      'The screens are kept by the server, and the link to it is offline.',
    );
  });

  it('asks for a host log by chat, and says why a refusal was one', async () => {
    const { ask, sent, deliver } = harness();
    const ok = ask.hostLog('c1', { chatId: 'c2' }, 50, {});
    expect(sent[0]).toEqual({
      type: 'patch.host_log.request',
      requestId: expect.any(String),
      sourceChatId: 'c1',
      chatId: 'c2',
      lines: 50,
    });
    const result = { hostId: 'h', path: '/p', lines: ['x'] };
    await deliver({
      type: 'patch.host_log.response',
      requestId: (sent[0] as { requestId: string }).requestId,
      sourceChatId: 'c1',
      ok: true,
      result,
    } as WireEvent);
    expect(await ok).toEqual(result);
    const refused = ask.hostLog('c1', { host: 'zzz' }, undefined, {});
    await deliver({
      type: 'patch.host_log.response',
      requestId: (sent[1] as { requestId: string }).requestId,
      sourceChatId: 'c1',
      ok: false,
      error: { code: 'host_not_registered', message: 'host "zzz" matches no registered host' },
    } as WireEvent);
    await expect(refused).rejects.toThrow('matches no registered host');
  });

  it('answers two host-log reads from one chat by request, whatever order they finish in', async () => {
    const { ask, sent, deliver } = harness();
    const a = ask.hostLog('c1', { host: 'a' }, undefined, {});
    const b = ask.hostLog('c1', { host: 'b' }, undefined, {});
    const id = (i: number) => (sent[i] as { requestId: string }).requestId;
    const reply = (i: number, hostId: string) =>
      deliver({
        type: 'patch.host_log.response',
        requestId: id(i),
        sourceChatId: 'c1',
        ok: true,
        result: { hostId, path: '/p', lines: [] },
      } as WireEvent);
    await reply(1, 'host-b');
    await reply(0, 'host-a');
    expect((await a).hostId).toBe('host-a');
    expect((await b).hostId).toBe('host-b');
  });

  it('builds the activity request without unset optionals', () => {
    const { ask, sent } = harness();
    void ask.activity('c1', { since: 1, until: 2 }, {}).catch(() => undefined);
    expect(sent[0]).toEqual({
      type: 'patch.activity.request',
      sourceChatId: 'c1',
      requestId: expect.any(String),
      mayAsk: true,
      since: 1,
      until: 2,
    });
  });
});
