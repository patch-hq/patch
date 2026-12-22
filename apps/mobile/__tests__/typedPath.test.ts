import { ApiError, api } from '@patch/client';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { absoluteFrom, kindOf } from '../src/lib/typedPath';

describe('absoluteFrom', () => {
  it('expands ~ and cleans the path', () => {
    expect(absoluteFrom('~/projects/', '/home/tom')).toBe('/home/tom/projects');
    expect(absoluteFrom(' ~ ', '/home/tom')).toBe('/home/tom');
    expect(absoluteFrom('/a/./b/../c//d', null)).toBe('/a/c/d');
    expect(absoluteFrom('/', null)).toBe('/');
  });
  it('refuses what is not a path, and ~ without a known home', () => {
    expect(absoluteFrom('walk', '/home/tom')).toBeNull();
    expect(absoluteFrom('~/x', null)).toBeNull();
    expect(absoluteFrom('~tom/x', '/home/tom')).toBeNull();
  });
});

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
