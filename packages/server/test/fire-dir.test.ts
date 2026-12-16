import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FireDir } from '../src/jobs/fire-dir.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'fire-dir-'));
  const logger = { warn: vi.fn(), error: vi.fn() };
  return {
    dir: join(root, 'd'),
    logger,
    make: (d: string) => new FireDir<{ n: number }>(d, logger, 'record'),
  };
}

describe('FireDir', () => {
  it('does not create its directory until something is written', () => {
    const { dir, make } = setup();
    expect(make(dir).list()).toEqual([]);
    expect(existsSync(dir)).toBe(false);
  });

  it('round-trips records and leaves no temp file behind', () => {
    const { dir, make } = setup();
    const d = make(dir);
    d.put('a.json', { n: 1 });
    d.put('b.jsonl', { n: 2 });
    expect(d.list().map((r) => r.entry.n)).toEqual([1, 2]);
    expect(readdirSync(dir).some((n) => n.endsWith('.tmp'))).toBe(false);
    expect(d.remove('a.json')).toBe(true);
    expect(d.read('a.json')).toBeNull();
  });

  it('says so about a record it cannot read, and sweep removes it with the stale ones', () => {
    const { dir, logger, make } = setup();
    const d = make(dir);
    d.put('old.json', { n: 1 });
    d.put('new.json', { n: 9 });
    writeFileSync(join(dir, 'bad.json'), '{nope', 'utf8');
    expect(d.list().map((r) => r.name)).toEqual(['new.json', 'old.json']);
    expect(logger.error).toHaveBeenCalledOnce();
    d.sweep((e) => e.n < 5);
    expect(readdirSync(dir)).toEqual(['new.json']);
  });
});
