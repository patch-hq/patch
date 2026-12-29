// The diag broker (spec/16 § Diagnostics): requests wait for the device's
// answer, chunks of a capture are joined, and a silent or absent device is
// reported as such.

import { describe, it, expect } from 'vitest';
import type { DeviceDiagFrame } from '@patch/wire/device-control';
import { createDeviceAsks } from '../src/device-control.js';
import {
  DeviceDiag,
  DIAG_ANSWER_MAX_CHARS,
  DIAG_CLIP_MAX_BYTES,
  DiagError,
  diagTimeoutMs,
} from '../src/device-diag.js';

/** A diag broker over a real device-asks link; `reach` says whether the device is connected. */
function rig(opts: { reach?: boolean; timeoutMs?: () => number; goneAfter?: number } = {}) {
  const sent: { id: string; frame: DeviceDiagFrame }[] = [];
  const reach = opts.reach ?? true;
  let n = 0;
  const send = (id: string, frame: DeviceDiagFrame): boolean =>
    reach && (sent.push({ id, frame }), true);
  const link = createDeviceAsks({
    send: (id, frame) => send(id, frame as DeviceDiagFrame),
    idGenerator: () => `r${++n}`,
    logger: { warn: () => undefined },
  });
  const d = new DeviceDiag({
    asks: link.asks,
    connected: () => reach,
    send,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  });
  return {
    d,
    link,
    sent,
    result: (id: string, frame: object) =>
      link.frame({ type: 'diag_result', requestId: 'r1', ...frame } as never, id),
  };
}

describe('device diagnostics broker', () => {
  it('waits for the measurement the command asks for, capped, plus answer time', () => {
    expect(diagTimeoutMs('info')).toBe(20_000);
    expect(diagTimeoutMs('miclevel 3000 wake')).toBe(23_000);
    expect(diagTimeoutMs('miclevel 999999')).toBe(80_000);
  });

  it('joins a chunked answer and only accepts it from the device that was asked', async () => {
    const { d, link, sent, result } = rig();
    const p = d.run('dev-a', 'capture 100');
    expect(sent).toEqual([
      { id: 'dev-a', frame: { type: 'diag', requestId: 'r1', command: 'capture 100' } },
    ]);
    const chunk = (r: object) => ({ ok: true, output: '', more: true, ...r });
    expect(result('dev-b', chunk({ output: 'x', more: false }))).toBe(false);
    expect(result('dev-a', chunk({ output: 'level\n' }))).toBe(true);
    expect(result('dev-a', chunk({ audio: Buffer.from([1, 2]).toString('base64') }))).toBe(true);
    expect(
      result('dev-a', chunk({ audio: Buffer.from([3]).toString('base64'), more: false })),
    ).toBe(true);
    const a = await p;
    expect(a.ok).toBe(true);
    expect(a.output).toBe('level\n');
    expect([...a.audio!]).toEqual([1, 2, 3]);
    // Answered: a late frame for it is unknown.
    expect(result('dev-a', chunk({ more: false }))).toBe(false);
    expect(link.asks.inFlight()).toBe(0);
  });

  it('sends a clip ahead of its command in chunks that fit the device frame, the last saying so', async () => {
    const { d, sent, link } = rig();
    const clip = Buffer.alloc(4000, 7);
    const p = d.run('dev-a', 'inject both -6', clip).catch(() => undefined);
    const frames = sent.map((s) => s.frame);
    expect(frames.map((f) => [f.command, f.more])).toEqual([
      ['inject both -6', true],
      ['inject both -6', true],
      ['inject both -6', false],
    ]);
    expect(Buffer.concat(frames.map((f) => Buffer.from(f.audio!, 'base64')))).toEqual(clip);
    for (const f of frames) expect(JSON.stringify(f).length).toBeLessThan(4096);
    expect(diagTimeoutMs('inject both', 32_000)).toBe(21_000);
    link.gone('dev-a');
    await p;
  });

  it('a failed chunk fails the answer', async () => {
    const { d, result } = rig();
    const p = d.run('dev-a', 'nonsense');
    result('dev-a', { ok: false, output: 'unknown', more: false });
    expect(await p).toEqual({ ok: false, output: 'unknown' });
  });

  it('an answer that never stops growing fails the request at the cap', async () => {
    const { d, link, result } = rig();
    const failed = d.run('dev-a', 'capture 100').catch((e: unknown) => e);
    const audio = Buffer.alloc(3072).toString('base64');
    const more = (): boolean => result('dev-a', { ok: true, output: 'x', audio, more: true });
    let kept = 0;
    while (kept <= DIAG_ANSWER_MAX_CHARS && more()) kept += audio.length;
    expect(kept).toBeLessThanOrEqual(DIAG_ANSWER_MAX_CHARS);
    expect(await failed).toMatchObject({ code: 'device_answer_too_large' });
    expect(link.asks.inFlight()).toBe(0);
    expect(more()).toBe(false);
  });

  it('takes the longest capture a device makes', async () => {
    const { d, result } = rig();
    const p = d.run('dev-a', 'capture 15000');
    const audio = Buffer.alloc(DIAG_CLIP_MAX_BYTES).toString('base64');
    result('dev-a', { ok: true, output: '', audio, more: false });
    expect((await p).audio).toHaveLength(DIAG_CLIP_MAX_BYTES);
  });

  it('says when the device is not connected, leaves, or does not answer in time', async () => {
    await expect(rig({ reach: false }).d.run('dev-a', 'info')).rejects.toMatchObject({
      code: 'device_offline',
    });
    const gone = rig();
    const left = gone.d.run('dev-a', 'info');
    gone.link.gone('dev-a');
    await expect(left).rejects.toMatchObject({ code: 'device_offline' });
    const silent = rig({ timeoutMs: () => 20 });
    const err = await silent.d.run('dev-a', 'info').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DiagError);
    expect((err as DiagError).code).toBe('device_timeout');
  });

  it('fails offline when a later chunk of a clip does not go', async () => {
    const { link } = rig();
    let calls = 0;
    const flaky = new DeviceDiag({
      asks: link.asks,
      connected: () => true,
      send: () => ++calls < 2,
    });
    await expect(flaky.run('dev-a', 'inject both', Buffer.alloc(4000))).rejects.toMatchObject({
      code: 'device_offline',
    });
    expect(link.asks.inFlight()).toBe(0);
  });
});
