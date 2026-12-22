import { beforeEach, describe, expect, it } from 'vitest';
import { decodeCompat, resetWireCompatStats, wireCompatStats } from '../src/codec.js';

const sizes = (): number[] => Object.values(wireCompatStats()).map((m) => Object.keys(m).length);
const longestKey = (): number =>
  Math.max(...Object.values(wireCompatStats()).flatMap((m) => Object.keys(m).map((k) => k.length)));

describe('compat counters under a flood of junk', () => {
  beforeEach(() => resetWireCompatStats());

  it('keeps a bounded number of keys, and counts the rest together', () => {
    for (let i = 0; i < 5_000; i++) {
      decodeCompat(JSON.stringify({ type: `junk.${i}` }));
      const junkFields = Object.fromEntries(
        Array.from({ length: 20 }, (_, k) => [`junk_${i}_${k}`, 1]),
      );
      decodeCompat(
        JSON.stringify({
          type: 'hello',
          clientType: 'surface-web',
          clientVersion: '1',
          protocol: 1,
          ...junkFields,
        }),
      );
    }
    for (const size of sizes()) expect(size).toBeLessThanOrEqual(257);
    const stats = wireCompatStats();
    expect(stats.unknownTypes['<other>']).toBeGreaterThan(4_000);
    expect(stats.unknownFields['<other>']).toBeGreaterThan(4_000);
  });

  it('cuts a long key short', () => {
    decodeCompat(
      JSON.stringify({
        type: 'hello',
        clientType: 'surface-web',
        clientVersion: '1',
        protocol: 1,
        ['k'.repeat(100_000)]: 1,
      }),
    );
    expect(Object.keys(wireCompatStats().unknownFields)).toHaveLength(1);
    expect(longestKey()).toBeLessThanOrEqual(129);
  });
});
