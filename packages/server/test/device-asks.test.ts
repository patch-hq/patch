// The server asking a device and waiting for its answer (`createDeviceAsks` in `device-control.ts`).

import { describe, expect, it, vi } from 'vitest';
import { createDeviceAsks } from '../src/device-control.js';

function setup(sends = true) {
  const sent: Array<{ id: string; type: string }> = [];
  const warn = vi.fn();
  const link = createDeviceAsks({
    send: (id, frame) => (sent.push({ id, type: frame.type }), sends),
    idGenerator: () => 'r1',
    logger: { warn },
  });
  const status = () =>
    link.asks.ask({
      peerId: 'tv1',
      surfaceId: 'tv1',
      timeoutMs: 1_000,
      frame: (requestId) => ({ type: 'tv_command', requestId, action: 'status' }),
    });
  const answer = { type: 'tv_result', requestId: 'r1', ok: true, message: 'on' } as const;
  return { link, sent, warn, status, answer };
}

describe('asking a device', () => {
  it('settles with the answer of the device that was asked, and says it was taken', async () => {
    const { link, status, answer } = setup();
    const pending = status();
    expect(link.frame(answer, 'tv1')).toBe(true);
    expect(await pending).toMatchObject({ kind: 'answer', peerId: 'tv1' });
    expect(link.asks.inFlight()).toBe(0);
  });

  it('refuses an answer from another device, and one nobody waits for', async () => {
    const { link, status, answer, warn } = setup();
    void status();
    expect(link.frame(answer, 'tv2')).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(link.frame({ ...answer, requestId: 'nope' }, 'tv1')).toBe(false);
    expect(link.asks.inFlight()).toBe(1);
    expect(link.frame(answer, 'tv1')).toBe(true);
    expect(link.frame(answer, 'tv1')).toBe(false);
  });

  it('ends offline at once when the frame does not go, or when the device leaves', async () => {
    expect(await setup(false).status()).toMatchObject({ kind: 'offline', peerId: 'tv1' });
    const { link, status } = setup();
    const pending = status();
    link.gone('tv2');
    expect(link.asks.inFlight()).toBe(1);
    link.gone('tv1');
    expect(await pending).toMatchObject({ kind: 'offline', peerId: 'tv1' });
  });
});
