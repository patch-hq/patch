import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  MAX_PAGE_ASKS,
  PAGE_ASKS_READ_MS,
  PageAskGate,
  pageAskIn,
  sendPageAsks,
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
    let shown: PageAsksShown = { asks: [], ready: false };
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
  await sendPageAsks('/api/chats/c1/artifact/a1', asks);
  expect(sent.mock.calls).toEqual([['c1', 'a1', { id: '2', text: 'Step done 1\nStep done 2' }]]);
});
