// A move between filesystems says so, rather than a raw errno.

import { describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  rename: vi.fn().mockRejectedValue(Object.assign(new Error('cross-device'), { code: 'EXDEV' })),
}));

const { move } = await import('../../src/hostFiles/ops.js');

describe('move', () => {
  it('names a cross-filesystem move as one', async () => {
    await expect(move('/tmp', '/tmp/patch-exdev-target-never-made')).rejects.toMatchObject({
      code: 'internal',
      message: expect.stringContaining('across filesystems'),
    });
  });
});
