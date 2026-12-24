// The broker's clock starts when an ask goes out, and a queued ask is always reached (spec/10 § Credentials on a host).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { CredentialBroker } from '../src/credentialBroker.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const silent = { info: () => undefined, warn: () => undefined };

function rig() {
  const sent: Array<Extract<WireEvent, { type: 'credential.request' }>> = [];
  const broker = new CredentialBroker({
    hostId: 'h',
    isOnline: () => true,
    logger: silent,
    send: (e) => sent.push(e as never),
  });
  const ask = (n: number) => {
    const outcome: { value?: string; failed?: string } = {};
    void broker.get('claude', `a${n}`, { purpose: 't' }).then(
      (c) => (outcome.value = c.value),
      (e: Error) => (outcome.failed = e.name),
    );
    return outcome;
  };
  const answerAll = (from = 0) => {
    for (const r of sent.slice(from)) {
      broker.answer({ type: 'credential.response', requestId: r.requestId, value: r.id } as never);
    }
  };
  return { broker, sent, ask, answerAll };
}

describe('credential asks and the queue', () => {
  it('lets only 8 asks out at once', () => {
    const { sent, ask } = rig();
    for (let i = 0; i < 20; i++) ask(i);
    expect(sent).toHaveLength(8);
  });

  it('starts the clock when an ask goes out, not when it joins the queue', async () => {
    const { sent, ask, broker } = rig();
    const outcomes = Array.from({ length: 9 }, (_, i) => ask(i));
    // The ninth waits behind eight. One is answered at 29 s, which frees its place.
    await vi.advanceTimersByTimeAsync(29_000);
    broker.answer({
      type: 'credential.response',
      requestId: sent[0]!.requestId,
      value: 'x',
    } as never);
    expect(sent).toHaveLength(9);
    // 40 s after it joined the queue, 11 s after it went out: still waiting, not failed.
    await vi.advanceTimersByTimeAsync(11_000);
    expect(outcomes[8]!.failed).toBeUndefined();
    broker.answer({
      type: 'credential.response',
      requestId: sent[8]!.requestId,
      value: 'y',
    } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomes[8]!.value).toBe('y');
  });

  it('reaches every queued ask even when the server never answers: each place is held only to its own deadline', async () => {
    const { sent, ask } = rig();
    const outcomes = Array.from({ length: 20 }, (_, i) => ask(i));
    await vi.advanceTimersByTimeAsync(30_100);
    expect(outcomes.filter((o) => o.failed).length).toBe(8);
    expect(sent).toHaveLength(16);
    await vi.advanceTimersByTimeAsync(30_100);
    expect(outcomes.filter((o) => o.failed).length).toBe(16);
    expect(sent).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(30_100);
    // All twenty ended, each 30 s after it went out.
    expect(outcomes.every((o) => o.failed === 'CredentialUnanswered')).toBe(true);
  });

  it('takes an answer that was on its way when the link dropped and came back', async () => {
    const { broker, sent, ask } = rig();
    const outcomes = Array.from({ length: 12 }, (_, i) => ask(i));
    const first = sent.slice(0, 8);
    // Drop and reconnect: everything still waiting is asked again.
    broker.connected();
    expect(sent).toHaveLength(16);
    // The answers to the first sending arrive after the second.
    for (const r of first) {
      broker.answer({ type: 'credential.response', requestId: r.requestId, value: 'old' } as never);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomes.slice(0, 8).every((o) => o.value === 'old')).toBe(true);
    // The answers to the second sending are for asks already done: nothing happens, and the places stay counted right.
    for (const r of sent.slice(8, 16)) {
      broker.answer({
        type: 'credential.response',
        requestId: r.requestId,
        value: 'again',
      } as never);
    }
    const later = sent.length;
    const more = Array.from({ length: 10 }, (_, i) => ask(100 + i));
    expect(sent.length - later).toBeGreaterThan(0);
    for (const r of sent) {
      broker.answer({ type: 'credential.response', requestId: r.requestId, value: 'z' } as never);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect([...outcomes, ...more].every((o) => o.value !== undefined)).toBe(true);
  });
});
