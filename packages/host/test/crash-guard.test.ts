import { describe, it, expect, vi } from 'vitest';
import { handleUncaught } from '../src/crashGuard.js';

describe('handleUncaught', () => {
  it('logs fatally and exits 1, even on a write to a dead stream', () => {
    const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' });
    const logger = { fatal: vi.fn() };
    const exit = vi.fn();
    handleUncaught(err, logger, exit);
    expect(logger.fatal).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
