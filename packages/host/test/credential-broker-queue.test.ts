// The broker's clock starts when an ask goes out, and a queued ask is always reached (spec/10 § Credentials on a host).

import { serverAsksRig } from './helpers/server-asks.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { CredentialBroker } from '../src/credentialBroker.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const silent = { info: () => undefined, warn: () => undefined };

function rig() {
  const rig = serverAsksRig();
  const sent = rig.sent as Array<Extract<WireEvent, { type: 'credential.request' }>>;
  const broker = new CredentialBroker({ hostId: 'h', asks: rig.asks, logger: silent });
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
  return { broker, sent, ask, answerAll, drop: rig.drop, up: () => rig.setOnline(true) };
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
    await vi.advanceTimersByTimeAsync(0);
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

  it('asks again after the link drops and comes back, and counts its places right', async () => {
    const { broker, sent, ask, drop, up } = rig();
    const outcomes = Array.from({ length: 12 }, (_, i) => ask(i));
    const first = sent.slice(0, 8);
    // Drop and reconnect: the asks that were out are asked again, a few at a time.
    drop();
    await vi.advanceTimersByTimeAsync(0);
    up();
    broker.connected();
    expect(sent).toHaveLength(16);
    // The first sending died with the link: its answers, arriving late, settle nothing.
    for (const r of first) {
      broker.answer({ type: 'credential.response', requestId: r.requestId, value: 'old' } as never);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomes.slice(0, 8).every((o) => o.value === undefined)).toBe(true);
    // The second sending is answered and settles them, once; a place freed by each lets the next ask out.
    for (const r of sent.slice(8, 16)) {
      broker.answer({
        type: 'credential.response',
        requestId: r.requestId,
        value: 'again',
      } as never);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomes.slice(0, 8).every((o) => o.value === 'again')).toBe(true);
    const later = sent.length;
    const more = Array.from({ length: 10 }, (_, i) => ask(100 + i));
    expect(sent.length - later).toBeGreaterThan(0);
    // Each answer frees a place, so the next asks go out a moment later: answer in rounds until none is left.
    for (let round = 0; round < 5; round++) {
      for (const r of sent) {
        broker.answer({ type: 'credential.response', requestId: r.requestId, value: 'z' } as never);
      }
      await vi.advanceTimersByTimeAsync(0);
    }
    expect([...outcomes, ...more].every((o) => o.value !== undefined)).toBe(true);
  });
});
