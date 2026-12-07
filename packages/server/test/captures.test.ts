// The capture store reads only the captures it made: a stray file in its folder
// (Finder's .DS_Store) or a capture cut off part-way (a full disk, a crash) must
// not stop every later capture and read.

import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CaptureStore } from '../src/captures.js';

const body = {
  surface: 'web' as const,
  route: '/chats/c1',
  viewport: { width: 1200, height: 800 },
  html: '<p>hi</p>',
};

describe('CaptureStore', () => {
  it('ignores a stray file in its folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-captures-'));
    const store = new CaptureStore(dir);
    store.add(body, 1000);
    writeFileSync(join(dir, '.DS_Store'), 'x');
    const added = store.add(body, 2000);
    expect(store.latest().meta.id).toBe(added.id);
  });

  it('a capture is in place whole or not at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-captures-'));
    const store = new CaptureStore(dir);
    const first = store.add(body, 1000);
    // What a capture cut off between making its folder and writing meta.json leaves.
    mkdirSync(join(dir, 'cap_cutoff'));
    writeFileSync(join(dir, 'cap_cutoff', 'page.html'), '<p>half</p>');
    expect(store.latest().meta.id).toBe(first.id);
    const second = store.add(body, 2000);
    expect(store.latest().meta.id).toBe(second.id);
    expect(readdirSync(dir).filter((n) => n.startsWith('.staging-'))).toEqual([]);
  });
});
