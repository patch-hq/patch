import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  PAGE_ACTIONS_READ_MS,
  PageActionsGate,
  type PageAction,
  type PageActionsAsked,
} from '../src/index.js';

const ask = (id: string, text = `Step done ${id}`) => ({
  type: 'patch:artifact-action',
  id,
  at: '2026-01-01T10:00:00+00:00',
  text,
});

describe('PageActionsGate', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp(send = vi.fn(async (_a: PageAction): Promise<unknown> => null)) {
    let asked: PageActionsAsked = { actions: [], ready: false };
    const reply = vi.fn();
    const failed = vi.fn();
    const changed = (a: PageActionsAsked): void => void (asked = a);
    const gate = new PageActionsGate({ send, reply, failed, changed });
    const read = (): void => void vi.advanceTimersByTime(PAGE_ACTIONS_READ_MS);
    return { gate, send, reply, failed, read, asked: () => asked };
  }

  it('sends nothing for the asking, and what was shown on Send, in order', async () => {
    const t = setUp();
    t.gate.receive(ask('1'));
    t.gate.receive(ask('2'));
    t.read();
    expect(t.send).not.toHaveBeenCalled();
    expect(t.asked().actions.map((a) => a.text)).toEqual(['Step done 1', 'Step done 2']);
    await t.gate.send();
    expect(t.send.mock.calls.map(([a]) => a.id)).toEqual(['1', '2']);
    expect(t.reply.mock.calls.map(([a]) => [a.id, a.ok])).toEqual([
      ['1', true],
      ['2', true],
    ]);
    expect(t.asked().actions).toEqual([]);
  });

  it('ignores a press that lands just as the page changes the words', async () => {
    const t = setUp();
    t.gate.receive(ask('1'));
    t.read();
    expect(t.asked().ready).toBe(true);
    t.gate.receive(ask('2'));
    expect(t.asked().ready).toBe(false);
    await t.gate.send();
    expect(t.send).not.toHaveBeenCalled();
    t.read();
    expect(t.asked().ready).toBe(true);
  });

  it('does not send what the page added while a send was under way', async () => {
    let done = (): void => undefined;
    const t = setUp(vi.fn(() => new Promise((r) => (done = () => r(null)))));
    t.gate.receive(ask('1'));
    t.read();
    const sent = t.gate.send();
    t.gate.receive(ask('2'));
    done();
    await sent;
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.asked().actions.map((a) => a.id)).toEqual(['2']);
  });

  it('tells the page when the user discards', () => {
    const t = setUp();
    t.gate.receive(ask('1'));
    t.gate.discard();
    expect(t.reply.mock.calls[0]![0]).toMatchObject({ id: '1', ok: false });
    expect(t.asked().actions).toEqual([]);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('keeps an action the server could not take, and drops one it refused', async () => {
    const send = vi
      .fn(async (_a: PageAction): Promise<unknown> => null)
      .mockRejectedValueOnce(new ApiError(429, 'busy', null))
      .mockRejectedValueOnce(new ApiError(403, 'action_not_declared', null));
    const t = setUp(send);
    t.gate.receive(ask('1'));
    t.read();
    await t.gate.send();
    expect(t.failed).toHaveBeenCalledTimes(1);
    expect(t.asked()).toMatchObject({ actions: [{ id: '1' }], ready: true });
    await t.gate.send();
    expect(t.failed).toHaveBeenCalledTimes(2);
    expect(t.reply.mock.calls[0]![0]).toMatchObject({ ok: false, error: 'action_not_declared' });
    expect(t.asked().actions).toEqual([]);
  });

  it('ignores anything that is not an action, and refuses a flood or an overlong one', () => {
    const t = setUp();
    for (const m of [null, 'x', { type: 'patch:artifact-scroll' }, { ...ask('1'), text: 7 }])
      t.gate.receive(m);
    expect(t.asked().actions).toEqual([]);
    t.gate.receive(ask('long', 'x'.repeat(4001)));
    expect(t.reply).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 25; i++) t.gate.receive(ask(String(i)));
    expect(t.asked().actions).toHaveLength(20);
    expect(t.reply).toHaveBeenCalledTimes(6);
  });
});
