// The diag broker (spec/16 § Diagnostics): requests wait for the device's
// answer, chunks of a capture are joined, and a silent or absent device is
// reported as such.

import { describe, it, expect } from 'vitest';
import type { DeviceDiagFrame } from '@patch/wire/device-control';
import {
  DeviceDiag,
  DIAG_CLIP_MAX_BYTES,
  DIAG_OUTPUT_MAX_BYTES,
  DiagError,
  diagTimeoutMs,
} from '../src/device-diag.js';

describe('device diagnostics broker', () => {
  it('waits for the measurement the command asks for, capped, plus answer time', () => {
    expect(diagTimeoutMs('info')).toBe(20_000);
    expect(diagTimeoutMs('miclevel 3000 wake')).toBe(23_000);
    expect(diagTimeoutMs('miclevel 999999')).toBe(80_000);
  });

  it('joins a chunked answer and only accepts it from the device that was asked', async () => {
    const sent: { id: string; frame: DeviceDiagFrame }[] = [];
    const d = new DeviceDiag({ send: (id, frame) => (sent.push({ id, frame }), true) });
    const p = d.run('dev-a', 'capture 100');
    const { requestId } = sent[0]!.frame;
    expect(sent[0]).toEqual({
      id: 'dev-a',
      frame: { type: 'diag', requestId, command: 'capture 100' },
    });
    const chunk = (r: object) =>
      ({ type: 'diag_result', requestId, ok: true, output: '', more: true, ...r }) as const;
    expect(d.result('dev-b', chunk({ output: 'x', more: false }))).toBe(false);
    expect(d.result('dev-a', chunk({ output: 'level\n' }))).toBe(true);
    expect(d.result('dev-a', chunk({ audio: Buffer.from([1, 2]).toString('base64') }))).toBe(true);
    expect(
      d.result('dev-a', chunk({ audio: Buffer.from([3]).toString('base64'), more: false })),
    ).toBe(true);
    const a = await p;
    expect(a.ok).toBe(true);
    expect(a.output).toBe('level\n');
    expect([...a.audio!]).toEqual([1, 2, 3]);
    // Answered: a late frame for it is unknown.
    expect(d.result('dev-a', chunk({ more: false }))).toBe(false);
  });

  it('sends a clip ahead of its command in chunks that fit the device frame, the last saying so', async () => {
    const frames: DeviceDiagFrame[] = [];
    const d = new DeviceDiag({ send: (_id, f) => (frames.push(f), true) });
    const clip = Buffer.alloc(4000, 7);
    void d.run('dev-a', 'inject both -6', clip).catch(() => undefined);
    expect(frames.map((f) => [f.command, f.more])).toEqual([
      ['inject both -6', true],
      ['inject both -6', true],
      ['inject both -6', false],
    ]);
    expect(Buffer.concat(frames.map((f) => Buffer.from(f.audio!, 'base64')))).toEqual(clip);
    for (const f of frames) expect(JSON.stringify(f).length).toBeLessThan(4096);
    expect(diagTimeoutMs('inject both', 32_000)).toBe(21_000);
  });

  it('a failed chunk fails the answer', async () => {
    let requestId = '';
    const d = new DeviceDiag({ send: (_id, f) => ((requestId = f.requestId), true) });
    const p = d.run('dev-a', 'nonsense');
    d.result('dev-a', {
      type: 'diag_result',
      requestId,
      ok: false,
      output: 'unknown',
      more: false,
    });
    expect(await p).toEqual({ ok: false, output: 'unknown' });
  });

  it('an answer that never stops growing fails the request at the cap, text or audio', async () => {
    for (const [piece, cap] of [
      [{ output: 'x'.repeat(8192) }, DIAG_OUTPUT_MAX_BYTES],
      [{ audio: Buffer.alloc(8192).toString('base64') }, DIAG_CLIP_MAX_BYTES],
    ] as const) {
      let requestId = '';
      const d = new DeviceDiag({ send: (_id, f) => ((requestId = f.requestId), true) });
      const failed = d.run('dev-a', 'capture 100').catch((e: unknown) => e);
      const more = (): boolean =>
        d.result('dev-a', {
          type: 'diag_result',
          requestId,
          ok: true,
          output: '',
          more: true,
          ...piece,
        });
      for (let sent = 8192; sent <= cap; sent += 8192) expect(more()).toBe(true);
      more(); // the one that crosses the cap
      expect(more()).toBe(false); // nothing is waiting, so nothing more is kept
      expect(await failed).toMatchObject({ code: 'device_answer_too_large' });
    }
  });

  it('takes the longest capture a device makes', async () => {
    let requestId = '';
    const d = new DeviceDiag({ send: (_id, f) => ((requestId = f.requestId), true) });
    const p = d.run('dev-a', 'capture 15000');
    const audio = Buffer.alloc(DIAG_CLIP_MAX_BYTES).toString('base64');
    d.result('dev-a', { type: 'diag_result', requestId, ok: true, output: '', audio, more: false });
    expect((await p).audio).toHaveLength(DIAG_CLIP_MAX_BYTES);
  });

  it('says when the device is not connected, or does not answer in time', async () => {
    const offline = new DeviceDiag({ send: () => false });
    await expect(offline.run('dev-a', 'info')).rejects.toMatchObject({ code: 'device_offline' });
    const silent = new DeviceDiag({ send: () => true, timeoutMs: () => 20 });
    const err = await silent.run('dev-a', 'info').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DiagError);
    expect((err as DiagError).code).toBe('device_timeout');
  });
});
