// A file's delete or rename that was already done is done: sent again after a drop, the answer "not found" is the first one landing.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, configureClient } from '../../src/index.js';
import { platformBase } from '../memory.js';

let fetchMock: ReturnType<typeof vi.fn>;
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  configureClient({ ...platformBase, credential: { ...platformBase.credential, load: () => 'j' } });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

describe('delete', () => {
  it('is done when the file is gone, whether or not this request is the one that removed it', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'not_found' }, 404));
    await expect(api.hostFileDelete('h1', '/a/b.txt')).resolves.toEqual({ path: '/a/b.txt' });
  });

  it('still refuses for any other reason', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'forbidden' }, 403));
    await expect(api.hostFileDelete('h1', '/a/b.txt')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('rename', () => {
  it('is done when the source is gone and the new name is there', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(
        json({ path: '/a', parent: '/', entries: [{ name: 'c.txt', type: 'file' }] }),
      );
    await expect(api.hostFileRename('h1', '/a/b.txt', '/a/c.txt')).resolves.toEqual({
      path: '/a/c.txt',
    });
    expect(String(fetchMock.mock.calls[1]![0])).toContain('/files?path=%2Fa');
  });

  it('looks in the root for a name made there', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(
        json({ path: '/', parent: null, entries: [{ name: 'c.txt', type: 'file' }] }),
      );
    await expect(api.hostFileRename('h1', '/b.txt', '/c.txt')).resolves.toEqual({ path: '/c.txt' });
    expect(String(fetchMock.mock.calls[1]![0])).toContain('/files?path=%2F');
  });

  it('is refused when the source is gone and the new name is not there', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(json({ path: '/a', parent: '/', entries: [] }));
    await expect(api.hostFileRename('h1', '/a/b.txt', '/a/c.txt')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('is refused as it was for any other answer, without looking further', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'exists' }, 409));
    await expect(api.hostFileRename('h1', '/a/b.txt', '/a/c.txt')).rejects.toMatchObject({
      status: 409,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
