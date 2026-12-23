// The pins every third-party download is checked against (spec/11 § Release verification).

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PINS, downloadPinned } from '../src/pins.js';

const BODY = Buffer.from('the pinned bytes');
const PIN = {
  url: 'https://example.invalid/thing',
  bytes: BODY.length,
  sha256: createHash('sha256').update(BODY).digest('hex'),
};
const serve = (body: Buffer): typeof fetch =>
  (async () => new Response(body)) as unknown as typeof fetch;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-pins-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('downloadPinned', () => {
  it('leaves the file only when its bytes are the pinned ones', async () => {
    await downloadPinned(PIN, join(dir, 'thing'), { fetchImpl: serve(BODY) });
    expect(readFileSync(join(dir, 'thing'))).toEqual(BODY);
  });

  it('refuses other bytes and leaves nothing behind', async () => {
    await expect(
      downloadPinned(PIN, join(dir, 'thing'), { fetchImpl: serve(Buffer.from('other')) }),
    ).rejects.toThrow(/does not match the pin/);
    expect(existsSync(join(dir, 'thing'))).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

it('fixes every pin to https, a size and a sha256, and never to a moving branch', () => {
  const found: Array<{ url: string; bytes: number; sha256: string }> = [];
  const walk = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return;
    if ('url' in v) found.push(v as (typeof found)[number]);
    else Object.values(v).forEach(walk);
  };
  walk(PINS);
  expect(found.length).toBeGreaterThan(20);
  for (const pin of found) {
    expect(pin.url).toMatch(/^https:\/\//);
    expect(pin.url).not.toMatch(/\/(main|master|latest)\//);
    expect(pin.bytes).toBeGreaterThan(0);
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
  }
});
