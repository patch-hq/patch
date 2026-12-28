import { describe, expect, it } from 'vitest';
import { formatBytes } from '../src/format-bytes.js';

describe('formatBytes', () => {
  it('picks the unit a person reads at a glance', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5 * 1024 ** 2)).toBe('5.0 MB');
    expect(formatBytes(1.2 * 1024 ** 3)).toBe('1.2 GB');
  });
});
