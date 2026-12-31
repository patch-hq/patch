import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  AskFirst,
  MAX_AUTO_SENDS,
  NO_PAGE_ASKS,
  PAGE_LONGEST_MS,
  PAGE_QUIET_MS,
  PAGE_RETRY_MS,
  sendsLine,
  wordsOf,
  MAX_PAGE_ASKS,
  PAGE_ASKS_READ_MS,
  PageAskGate,
  pageAskIn,
  pageSends,
  type PageAsk,
  type PageAsksShown,
} from '../src/index.js';
import { mediaApi } from '../src/rest/endpoints/media.js';

const said = (id: string, text = `Step done ${id}`) => ({
  type: 'patch:artifact-action',
  id,
  text,
});

describe('PageAskGate', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp(send = vi.fn(async (_asks: readonly PageAsk[]): Promise<unknown> => null)) {
    let shown: PageAsksShown = NO_PAGE_ASKS;
    const reply = vi.fn();
    const failed = vi.fn();
    const changed = (s: PageAsksShown): void => void (shown = s);
    const gate = new PageAskGate({ most: MAX_PAGE_ASKS, send, failed, changed });
    const say = (message: unknown): void => {
      const asked = pageAskIn(message, reply);
      if (asked) gate.ask(asked);
    };
    const read = (): void => {
      gate.reachedEnd();
      vi.advanceTimersByTime(PAGE_ASKS_READ_MS);
    };
    return { gate, say, send, reply, failed, read, shown: () => shown };
  }

  it('sends nothing for the asking, and what was shown, at once, on Send', async () => {
    const t = setUp();
    t.say(said('1'));
    t.say(said('2'));
    t.read();
    expect(t.send).not.toHaveBeenCalled();
    expect(t.shown().asks.map((a) => a.text)).toEqual(['Step done 1', 'Step done 2']);
    await t.gate.send();
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.send.mock.calls[0]![0].map((a) => a.id)).toEqual(['1', '2']);
    expect(t.reply.mock.calls.map(([a]) => [a.id, a.ok])).toEqual([
      ['1', true],
      ['2', true],
    ]);
    expect(t.shown().asks).toEqual([]);
  });

  it('shows hidden characters, and sends them as shown', async () => {
    const t = setUp();
    // Tag characters spell words an agent reads and a screen does not draw.
    t.say(said('1', 'Step done {"note":"\u{e0072}\u{e0075}\u{e006e}\u202e\u2028"}'));
    const shown = 'Step done {"note":"‹U+E0072›‹U+E0075›‹U+E006E›‹U+202E›‹U+2028›"}';
    expect(t.shown().asks.map((a) => a.text)).toEqual([shown]);
    t.read();
    await t.gate.send();
    expect(t.send.mock.calls[0]![0][0]!.text).toBe(shown);
  });

  it('ignores a press that lands just as the page changes the words', async () => {
    const t = setUp();
    t.say(said('1'));
    t.read();
    expect(t.shown().ready).toBe(true);
    t.say(said('2'));
    expect(t.shown().ready).toBe(false);
    await t.gate.send();
    expect(t.send).not.toHaveBeenCalled();
    t.read();
    expect(t.shown().ready).toBe(true);
  });

  it('sends nothing whose end has not been on screen, and asks again when more is added', async () => {
    const t = setUp();
    t.say(said('1'));
    vi.advanceTimersByTime(PAGE_ASKS_READ_MS * 10);
    expect(t.shown().ready).toBe(false);
    await t.gate.send();
    expect(t.send).not.toHaveBeenCalled();
    t.gate.reachedEnd();
    expect(t.shown().ready).toBe(true);
    t.say(said('2'));
    vi.advanceTimersByTime(PAGE_ASKS_READ_MS * 10);
    expect(t.shown().ready).toBe(false);
  });

  it('does not send what the page added while a send was under way', async () => {
    let done = (): void => undefined;
    const t = setUp(vi.fn(() => new Promise((r) => (done = () => r(null)))));
    t.say(said('1'));
    t.read();
    const sent = t.gate.send();
    t.say(said('2'));
    done();
    await sent;
    expect(t.send.mock.calls[0]![0].map((a) => a.id)).toEqual(['1']);
    expect(t.shown().asks.map((a) => a.id)).toEqual(['2']);
  });

  it('tells the page when the user discards', () => {
    const t = setUp();
    t.say(said('1'));
    t.gate.discard();
    expect(t.reply.mock.calls[0]![0]).toMatchObject({ id: '1', ok: false });
    expect(t.shown().asks).toEqual([]);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('keeps what the server could not take, and drops what it refused', async () => {
    const send = vi
      .fn(async (_asks: readonly PageAsk[]): Promise<unknown> => null)
      .mockRejectedValueOnce(new ApiError(500, 'busy', null))
      .mockRejectedValueOnce(new ApiError(404, 'artifact not found', null));
    const t = setUp(send);
    t.say(said('1'));
    t.read();
    await t.gate.send();
    expect(t.failed).toHaveBeenCalledTimes(1);
    expect(t.shown()).toMatchObject({ asks: [{ id: '1' }], ready: true });
    await t.gate.send();
    expect(t.failed).toHaveBeenCalledTimes(2);
    expect(t.reply.mock.calls[0]![0]).toMatchObject({ ok: false, error: 'artifact not found' });
    expect(t.shown().asks).toEqual([]);
  });

  it('ignores anything that is not an action, and refuses a flood or an overlong one', () => {
    const t = setUp();
    for (const m of [null, 'x', { type: 'patch:artifact-scroll' }, { ...said('1'), text: 7 }])
      t.say(m);
    expect(t.shown().asks).toEqual([]);
    t.say(said('long', 'x'.repeat(20_001)));
    expect(t.reply).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 25; i++) t.say(said(String(i)));
    expect(t.shown().asks).toHaveLength(MAX_PAGE_ASKS);
    expect(t.reply).toHaveBeenCalledTimes(6);
  });
});

it('one Send from a page is one message, a line for each thing done', async () => {
  const sent = vi.spyOn(mediaApi, 'actOnArtifact').mockResolvedValue(null);
  const asks = ['1', '2'].map((id) => pageAskIn(said(id), vi.fn())!);
  await pageSends('/api/chats/c1/artifact/a1').send(asks);
  expect(sent.mock.calls).toEqual([['c1', 'a1', { id: '2', text: 'Step done 1\nStep done 2' }]]);
});

it('a refusal that says to ask first is one, and any other is an error', async () => {
  const [ask] = [pageAskIn(said('1'), vi.fn())!];
  const { auto } = pageSends('/api/chats/c1/artifact/a1');
  const sends = vi.spyOn(mediaApi, 'artifactSends');
  sends.mockRejectedValueOnce(
    new ApiError(403, 'x', { error: 'ask_first', why: 'changed', version: 'v1' }),
  );
  await expect(auto.send([ask])).rejects.toMatchObject({ why: 'changed', version: 'v1' });
  sends.mockRejectedValueOnce(new ApiError(403, 'x', { error: 'speaker_not_trusted' }));
  await expect(auto.send([ask])).rejects.toBeInstanceOf(ApiError);
});

it('says the state once, as it was last', () => {
  const at = (id: string, state?: string) =>
    pageAskIn(said(id, `Done ${id}${state ? `\nPage state: ${state}` : ''}`), vi.fn())!;
  expect(wordsOf([at('1', '{"n":1}'), at('2', '{"n":2}'), at('3')])).toEqual([
    'Done 1',
    'Done 2',
    'Done 3',
    'Page state: {"n":2}',
  ]);
});

describe('a page that sends by itself', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp() {
    let shown: PageAsksShown = NO_PAGE_ASKS;
    const auto = {
      send: vi.fn(async (_asks: readonly PageAsk[]): Promise<unknown> => null),
      allow: vi.fn(async (_version: string): Promise<unknown> => null),
      stop: vi.fn(async (): Promise<unknown> => null),
      quietMs: PAGE_QUIET_MS,
    };
    const send = vi.fn(async () => null);
    const failed = vi.fn();
    const reply = vi.fn();
    const gate = new PageAskGate({
      most: MAX_PAGE_ASKS,
      send,
      auto,
      failed,
      changed: (s) => void (shown = s),
    });
    const say = (id: string): void => gate.ask(pageAskIn(said(id), reply)!);
    const ids = (): string[][] => auto.send.mock.calls.map(([asks]) => asks.map((a) => a.id));
    const read = async (): Promise<void> => {
      gate.reachedEnd();
      await vi.advanceTimersByTimeAsync(PAGE_ASKS_READ_MS);
    };
    return { gate, auto, send, failed, reply, say, ids, read, shown: () => shown };
  }

  it('groups what is done close together, and says so in one line', async () => {
    const t = setUp();
    t.say('1');
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS - 1);
    t.say('2');
    expect(sendsLine(t.shown())).toBe('2 changes waiting');
    expect(t.shown().asks).toEqual([]);
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    expect(t.ids()).toEqual([['1', '2']]);
    expect(sendsLine(t.shown())).toBe('2 changes sent');
    expect(t.reply.mock.calls.map(([a]) => a.ok)).toEqual([true, true]);
    // The next replaces it: nothing piles up.
    t.say('3');
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    expect(sendsLine(t.shown())).toBe('1 change sent');
  });

  it('does not wait for ever on a page that never goes quiet', async () => {
    const t = setUp();
    for (let i = 0; i * 1000 < PAGE_LONGEST_MS; i++) {
      t.say(String(i));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(t.ids()).toHaveLength(1);
  });

  it('sends what is waiting when the page is closed', async () => {
    const t = setUp();
    t.say('1');
    t.gate.close();
    expect(t.ids()).toEqual([['1']]);
    await vi.advanceTimersByTimeAsync(PAGE_LONGEST_MS);
    expect(t.ids()).toHaveLength(1);
  });

  it('tries again exactly what could not be sent, and says so once', async () => {
    const t = setUp();
    t.auto.send.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('off'));
    t.say('1');
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    t.say('2');
    expect(sendsLine(t.shown())).toBe('2 changes waiting');
    await vi.advanceTimersByTimeAsync(PAGE_RETRY_MS * 2 + PAGE_QUIET_MS);
    expect(t.ids()).toEqual([['1'], ['1'], ['1'], ['2']]);
    expect(t.failed).toHaveBeenCalledTimes(1);
  });

  it('asks where it may not, and goes by itself once the user lets it', async () => {
    const t = setUp();
    t.auto.send.mockRejectedValueOnce(new AskFirst('changed', 'v1'));
    t.say('1');
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    expect(t.shown()).toMatchObject({ asks: [{ id: '1' }], why: 'changed', canAlways: true });
    expect(sendsLine(t.shown())).toBeNull();
    await t.gate.always();
    expect(t.auto.allow).not.toHaveBeenCalled();
    await t.read();
    await t.gate.always();
    expect(t.auto.allow).toHaveBeenCalledWith('v1');
    expect(t.ids()).toEqual([['1'], ['1']]);
    expect(t.send).not.toHaveBeenCalled();
    expect(sendsLine(t.shown())).toBe('1 change sent');
  });

  it('judges the page again when it changed under the answer', async () => {
    const t = setUp();
    t.auto.send
      .mockRejectedValueOnce(new AskFirst('changed', 'v1'))
      .mockRejectedValueOnce(new AskFirst('changed', 'v2'));
    t.auto.allow.mockRejectedValueOnce(new ApiError(409, 'page_changed', null));
    t.say('1');
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    await t.read();
    await t.gate.always();
    expect(t.shown()).toMatchObject({ asks: [{ id: '1' }], ready: false });
    await t.read();
    await t.gate.always();
    expect(t.auto.allow.mock.calls).toEqual([['v1'], ['v2']]);
  });

  it('stops a page that keeps sending, and asks', async () => {
    const t = setUp();
    for (let i = 0; i <= MAX_AUTO_SENDS; i++) {
      t.say(String(i));
      await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    }
    expect(t.ids()).toHaveLength(MAX_AUTO_SENDS);
    expect(t.shown()).toMatchObject({ why: 'busy', canAlways: false });
    await t.read();
    await t.gate.send();
    expect(t.send).toHaveBeenCalledTimes(1);
  });

  it('asks before the next one once the user stops it', async () => {
    const t = setUp();
    t.say('1');
    await vi.advanceTimersByTimeAsync(PAGE_QUIET_MS);
    await t.gate.stop();
    expect(t.auto.stop).toHaveBeenCalledTimes(1);
    expect(sendsLine(t.shown())).toBeNull();
  });
});

it('a page at an address that is not an artifact’s is still shown, and refuses only a send', async () => {
  // Another server's page is none of this server's, though its path reads like one.
  for (const address of ['https://patch.test/a', 'https://other.test/api/chats/c1/artifact/a1']) {
    const { send, auto } = pageSends(address);
    const asks = [pageAskIn(said('1'), vi.fn())!];
    await expect(send(asks)).rejects.toThrow("not an artifact's address");
    await expect(auto.send(asks)).rejects.toThrow("not an artifact's address");
  }
});
