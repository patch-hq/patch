import { describe, it, expect, vi } from 'vitest';
import { handleUncaught } from '../src/crashGuard.js';

describe('handleUncaught', () => {
  it.each([
    ['a write EPIPE', Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' })],
    ['a write to a terminated process', new Error('Cannot write to terminated process')],
    [
      'a write ENOSPC',
      Object.assign(new Error('ENOSPC: no space left on device, write'), {
        code: 'ENOSPC',
        syscall: 'write',
      }),
    ],
    ['anything else', new Error('boom')],
  ])('logs fatally and exits 1 on %s', (_name, err) => {
    const logger = { fatal: vi.fn() };
    const exit = vi.fn();
    handleUncaught(err, logger, exit);
    expect(logger.fatal).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
