import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHUNK_BYTES, readChunks } from '../../src/migration/lines.js';
import { dir } from './fixture.js';

describe('reading a file in chunks', () => {
  it('ends every chunk on a line, holds back a torn tail, and grows for a line longer than a chunk', () => {
    const long = JSON.stringify({ seq: 1, text: 'x'.repeat(CHUNK_BYTES + 10) });
    const text = `{"a":1}\n${long}\n{"b":2}\n{"torn`;
    const path = dir.file('file.jsonl');
    writeFileSync(path, text);
    const chunks = [...readChunks(path, 0, Buffer.byteLength(text))];
    const joined = chunks.map((c) => c.text).join('');
    expect(joined).toBe(`{"a":1}\n${long}\n{"b":2}\n`);
    expect(chunks.every((c) => c.text.endsWith('\n'))).toBe(true);
    expect(chunks.at(-1)!.end).toBe(Buffer.byteLength(joined));
  });

  it('reads on from an offset and refuses a file shorter than what was imported', () => {
    const path = dir.file('file.jsonl');
    writeFileSync(path, '{"a":1}\n{"b":2}\n');
    expect([...readChunks(path, 8, 16)].map((c) => c.text)).toEqual(['{"b":2}\n']);
    expect(() => [...readChunks(path, 0, 99)]).toThrow('shorter');
  });
});
