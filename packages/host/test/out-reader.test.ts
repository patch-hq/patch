import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OutReader } from '../src/outReader.js';

const dirs: string[] = [];
function turnDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'patch-out-reader-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function readAll(reader: OutReader): { lines: Array<[string, number]>; exit: unknown } {
  const lines: Array<[string, number]> = [];
  for (;;) {
    const r = reader.read((line, end) => lines.push([line, end]));
    if (!r.more) return { lines, exit: r.exit };
  }
}

describe('OutReader', () => {
  it('reads nothing from a turn whose file does not exist yet', () => {
    expect(readAll(new OutReader(turnDir()))).toEqual({ lines: [], exit: undefined });
  });

  it('hands out whole lines with the offset just past each, and keeps a partial line for later', () => {
    const dir = turnDir();
    const reader = new OutReader(dir);
    writeFileSync(join(dir, 'out.jsonl'), '{"a":1}\n{"b":');
    expect(readAll(reader).lines).toEqual([['{"a":1}', 8]]);
    appendFileSync(join(dir, 'out.jsonl'), '2}\n');
    expect(readAll(reader).lines).toEqual([['{"b":2}', 16]]);
  });

  it('is complete only once the exit file exists and every line has been read', () => {
    const dir = turnDir();
    const reader = new OutReader(dir);
    writeFileSync(join(dir, 'out.jsonl'), 'x\n');
    expect(readAll(reader).exit).toBeUndefined();
    writeFileSync(join(dir, 'exit.json'), '{"code":0,"signal":null}\n');
    expect(readAll(reader).exit).toEqual({ code: 0, signal: null });
  });

  it('reads a file far larger than one read in bounded slices without losing or splitting a line', () => {
    const dir = turnDir();
    const count = 60_000;
    const body = Array.from({ length: count }, (_, i) => `{"n":${i},"pad":"${'x'.repeat(60)}"}`);
    writeFileSync(join(dir, 'out.jsonl'), `${body.join('\n')}\n`);
    const reader = new OutReader(dir);
    let reads = 0;
    const seen: string[] = [];
    for (;;) {
      reads += 1;
      const r = reader.read((line) => seen.push(line));
      if (!r.more) break;
    }
    expect(reads).toBeGreaterThan(1);
    expect(seen).toEqual(body);
  });
});
