import { describe, expect, it } from 'vitest';
import { createJitterBuffer } from '../src/jitter-buffer.js';

describe('the adaptive jitter buffer', () => {
  it('a steady line plays each chunk the moment it lands, and the buffer stays at none', () => {
    const buffer = createJitterBuffer();
    const piece = buffer.piece<string>();
    expect(piece.push('a', 0.1, 0)).toEqual(['a']);
    expect(piece.push('b', 0.1, 0.1)).toEqual(['b']);
    expect(piece.push('c', 0.1, 0.15)).toEqual(['c']);
    expect(buffer.seconds).toBe(0);
  });

  it('a late chunk is a gap, grows the buffer by its lateness, and the next piece holds that much first', () => {
    const dry: number[] = [];
    const grew: number[] = [];
    const buffer = createJitterBuffer({
      onDry: (ms) => dry.push(ms),
      onBuffer: (ms) => grew.push(ms),
    });
    const first = buffer.piece<string>();
    first.push('a', 0.1, 0);
    // Due at 0.1, arrives at 0.3: 200 ms late, and 200 ms of silence was heard.
    expect(first.push('b', 0.1, 0.3)).toEqual([]);
    expect(grew).toEqual([200]);
    expect(dry).toEqual([200]);
    expect(first.push('c', 0.1, 0.35)).toEqual(['b', 'c']);

    const next = buffer.piece<string>();
    expect(next.push('x', 0.1, 1)).toEqual([]);
    expect(next.push('y', 0.1, 1.05)).toEqual(['x', 'y']);
  });

  it('a piece shorter than the buffer plays once it is whole', () => {
    const buffer = createJitterBuffer();
    const first = buffer.piece<string>();
    first.push('a', 0.1, 0);
    first.push('b', 0.1, 0.5);
    first.finish(0.5);
    const short = buffer.piece<string>();
    expect(short.push('x', 0.1, 1)).toEqual([]);
    expect(short.finish(1.05)).toEqual(['x']);
    expect(short.finish(1.1)).toEqual([]);
  });

  it('each call measures its own line: a new buffer starts at none', () => {
    const old = createJitterBuffer();
    const p = old.piece<string>();
    p.push('a', 0.1, 0);
    p.push('b', 0.1, 1);
    expect(createJitterBuffer().seconds).toBe(0);
  });
});
