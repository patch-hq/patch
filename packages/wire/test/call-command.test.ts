import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallCommandOutbox, CALL_COMMAND_RETRY_MS } from '../src/call-command.js';
import type { CallCommandEvent } from '../src/call-model.js';

describe('CallCommandOutbox', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends a command at once and holds it until the server answers', () => {
    const sent: CallCommandEvent[] = [];
    const box = new CallCommandOutbox({ send: (e) => sent.push(e) });
    box.request({ op: 'end', callId: 'c1' });
    expect(sent).toMatchObject([{ type: 'call.command', op: 'end', callId: 'c1' }]);
    vi.advanceTimersByTime(CALL_COMMAND_RETRY_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId);
    box.acked(sent[0]!.requestId);
    vi.advanceTimersByTime(CALL_COMMAND_RETRY_MS * 3);
    expect(sent).toHaveLength(2);
    expect(box.size()).toBe(0);
  });

  it('with the server channel down, holds the commands and sends them in order when the link is back', () => {
    const sent: CallCommandEvent[] = [];
    let up = false;
    const box = new CallCommandOutbox({
      send: (e) => {
        if (!up) throw new Error('not connected');
        sent.push(e);
      },
    });
    box.request({ op: 'pause', callId: 'c1', pauseReason: 'button' });
    box.request({ op: 'resume', callId: 'c1' });
    expect(sent).toEqual([]);
    expect(box.size()).toBe(2);
    up = true;
    box.onReconnect();
    expect(sent.map((e) => e.op)).toEqual(['pause', 'resume']);
    for (const e of sent) box.acked(e.requestId);
    expect(box.size()).toBe(0);
  });

  it('gives each command its own request id, and ignores an answer to one it does not hold', () => {
    const sent: CallCommandEvent[] = [];
    const box = new CallCommandOutbox({ send: (e) => sent.push(e) });
    box.request({ op: 'start', chatId: 'a', kind: 'agent' });
    box.request({ op: 'start', chatId: 'b', kind: 'agent' });
    expect(new Set(sent.map((e) => e.requestId)).size).toBe(2);
    box.acked('nope');
    expect(box.size()).toBe(2);
    box.reset();
    expect(box.size()).toBe(0);
  });
});
