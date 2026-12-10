// A new voice-device firmware release is announced to connected devices once
// (spec/16 § Firmware updates); the first look only records.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkFirmwareOnce,
  latestFirmwareTag,
  startFirmwareWatch,
} from '../src/voice-firmware-watch.js';

const release = (tag: string, over: Record<string, unknown> = {}): typeof fetch =>
  (async () =>
    new Response(
      JSON.stringify({ tag_name: tag, assets: [{ name: 'manifest.json' }], ...over }),
    )) as typeof fetch;

describe('voice firmware watch', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-fw-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const opts = (tag: string, nudge = vi.fn(async () => 2), over = {}) => ({
    stateFile: join(dir, 'seen'),
    nudge,
    log: () => {},
    logError: () => {},
    fetchImpl: release(tag, over),
  });

  it('records the first release without nudging, nudges on a new one, then stays quiet', async () => {
    const nudge = vi.fn(async () => 2);
    expect(await checkFirmwareOnce(opts('v0.2.6', nudge))).toBe(false);
    expect(nudge).not.toHaveBeenCalled();
    expect(await checkFirmwareOnce(opts('v0.2.6', nudge))).toBe(false);
    expect(await checkFirmwareOnce(opts('v0.2.7', nudge))).toBe(true);
    expect(nudge).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, 'seen'), 'utf8').trim()).toBe('v0.2.7');
    expect(await checkFirmwareOnce(opts('v0.2.7', nudge))).toBe(false);
    expect(nudge).toHaveBeenCalledTimes(1);
  });

  it('ignores a release whose manifest is not yet published, and drafts', async () => {
    expect(await latestFirmwareTag(release('v1', { assets: [] }))).toBeNull();
    expect(await latestFirmwareTag(release('v1', { draft: true }))).toBeNull();
  });

  it('looks again with the ETag and treats 304 as unchanged, so polling does not use the rate limit', async () => {
    const cache = { value: null };
    const seen: (string | undefined)[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      const inm = (init.headers as Record<string, string>)['if-none-match'];
      seen.push(inm);
      if (inm === '"e1"') return new Response(null, { status: 304 });
      return new Response(JSON.stringify({ tag_name: 'v1', assets: [{ name: 'manifest.json' }] }), {
        headers: { etag: '"e1"' },
      });
    }) as unknown as typeof fetch;
    expect(await latestFirmwareTag(f, cache)).toBe('v1');
    expect(await latestFirmwareTag(f, cache)).toBe('v1');
    expect(seen).toEqual([undefined, '"e1"']);
  });

  it('names a rate-limited 403 as such', async () => {
    const f = (async () =>
      new Response('', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
      })) as typeof fetch;
    await expect(latestFirmwareTag(f, { value: null })).rejects.toThrow(/403 \(rate limited/);
  });

  it('a GitHub error is thrown, not swallowed', async () => {
    const f = (async () => new Response('', { status: 500 })) as typeof fetch;
    await expect(latestFirmwareTag(f)).rejects.toThrow('500');
  });

  it('waits out a rate limit until the reset instead of failing every tick', async () => {
    vi.useFakeTimers();
    try {
      let t = 1_800_000_000_000 - 60_000;
      let calls = 0;
      const f = (async () => {
        calls++;
        return new Response('', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' },
        });
      }) as typeof fetch;
      const logError = vi.fn();
      const log = vi.fn();
      const stop = startFirmwareWatch(
        { stateFile: join(dir, 'seen'), nudge: async () => 0, log, logError, fetchImpl: f },
        1000,
        () => t,
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toBe(1);
      // Said once, as a warning, with the reason.
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0]![0]).toMatch(/paused: GitHub answered 403 \(rate limited/);
      expect(log).not.toHaveBeenCalled();
      t += 120_000;
      await vi.advanceTimersByTimeAsync(1000);
      expect(calls).toBe(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
