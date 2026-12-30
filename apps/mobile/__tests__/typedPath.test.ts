import { ApiError, api } from '@patch/client';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { kindOf } from '../src/lib/typedPath';

describe('kindOf', () => {
  afterEach(() => vi.restoreAllMocks());
  it('is dir when it lists, file when the host says it is not a directory, and an error otherwise', async () => {
    const list = vi.spyOn(api, 'hostFilesList');
    list.mockResolvedValueOnce({ path: '/a', parent: '/', entries: [] });
    expect(await kindOf('h', '/a')).toBe('dir');
    list.mockRejectedValueOnce(
      new ApiError(400, 'not_a_directory: /a/f', { error: 'not_a_directory' }),
    );
    expect(await kindOf('h', '/a/f')).toBe('file');
    list.mockRejectedValueOnce(new ApiError(404, 'not_found: /nope', { error: 'not_found' }));
    await expect(kindOf('h', '/nope')).rejects.toThrow('not_found');
  });
});
