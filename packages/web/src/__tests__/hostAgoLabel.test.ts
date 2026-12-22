import { describe, it, expect, vi } from 'vitest';
import { agoLabel } from '../routes/settings/hostWrite';

describe('agoLabel (host heartbeat)', () => {
  it('is "never" without a heartbeat, otherwise how long ago it was', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000_000_000);
    try {
      expect(agoLabel(null)).toBe('never');
      expect(agoLabel(10_000_000_000 - 4_000)).toBe('just now');
      expect(agoLabel(10_000_000_000 - 180_000)).toBe('3m ago');
      expect(agoLabel(10_000_000_000 - 3_700_000)).toBe('1h ago');
      expect(agoLabel(10_000_000_000 - 90_000_000)).toBe('1d ago');
    } finally {
      vi.useRealTimers();
    }
  });
});
