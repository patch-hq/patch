import { describe, expect, test } from 'vitest';
import { PIECE_SAMPLES, piecesOf, readPieces, readingOf } from '../src/recording-pieces.js';

const SECOND = 16000;
const loud = (seconds: number): Int16Array => new Int16Array(seconds * SECOND).fill(9000);

describe('a recording cut into pieces', () => {
  test('a recording that fits in one request is one piece', () => {
    const pcm = loud(120);
    expect(piecesOf(pcm)).toHaveLength(1);
  });

  test('a long one is cut where it is quietest near the limit, and nothing is lost or repeated', () => {
    const pcm = loud(12 * 60);
    const quietAt = 4 * 60 + 50;
    pcm.fill(0, quietAt * SECOND, (quietAt + 1) * SECOND);
    const pieces = piecesOf(pcm);
    expect(pieces.length).toBe(3);
    expect(pieces.reduce((n, p) => n + p.length, 0)).toBe(pcm.length);
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(PIECE_SAMPLES);
    const cut = pieces[0]!.length / SECOND;
    expect(cut).toBeGreaterThan(quietAt);
    expect(cut).toBeLessThan(quietAt + 1);
  });

  test('pieces are read in order and joined once each', async () => {
    const pcm = loud(11 * 60);
    const order: number[] = [];
    const text = await readPieces(readingOf(pcm), async (p) => {
      order.push(p.length);
      return `piece${order.length}`;
    });
    expect(text).toBe('piece1 piece2 piece3');
    expect(order.reduce((a, b) => a + b, 0)).toBe(pcm.length);
  });

  test('a piece that fails stays unread, and a retry reads only what is left', async () => {
    const reading = readingOf(loud(11 * 60));
    let calls = 0;
    await expect(
      readPieces(reading, async () => {
        calls += 1;
        if (calls === 2) throw new Error('offline');
        return `piece${calls}`;
      }),
    ).rejects.toThrow('offline');
    expect(reading.texts).toEqual(['piece1']);
    const again: number[] = [];
    const text = await readPieces(reading, async () => {
      again.push(1);
      return `later${again.length}`;
    });
    expect(again).toHaveLength(2);
    expect(text).toBe('piece1 later1 later2');
  });
});
