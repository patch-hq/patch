// A new voice-device firmware release is announced to connected devices once
// (spec/16 § Firmware updates); the first look only records.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFirmwareOnce, latestFirmwareTag } from '../src/voice-firmware-watch.js';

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

  it('a GitHub error is thrown, not swallowed', async () => {
    const f = (async () => new Response('', { status: 500 })) as typeof fetch;
    await expect(latestFirmwareTag(f)).rejects.toThrow('500');
  });
});
