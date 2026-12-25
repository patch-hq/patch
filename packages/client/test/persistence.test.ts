import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JOBS_CACHE_KEY, loadCachedJobs, loadLastNewChat, saveLastNewChat } from '../src/index.js';
import { memory } from './memory.js';

beforeEach(() => memory.clear());

describe('jobs cache', () => {
  it('reports and drops content that is not a list', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    memory.set(JOBS_CACHE_KEY, '{"jobs":[]}');
    expect(loadCachedJobs()).toBeUndefined();
    expect(memory.has(JOBS_CACHE_KEY)).toBe(false);
    memory.set(JOBS_CACHE_KEY, 'not json');
    expect(loadCachedJobs()).toBeUndefined();
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });
});

describe('last new chat', () => {
  it('reads a save without a model or permission mode as null for both', () => {
    saveLastNewChat({ hostId: 'h', folder: '/f', model: null });
    expect(loadLastNewChat()).toEqual({
      hostId: 'h',
      folder: '/f',
      model: null,
      permissionMode: null,
    });
  });

  it('says so when the stored value is unusable', () => {
    memory.set('patch.newChat.last.v1', 'nope');
    expect(() => loadLastNewChat()).toThrow('not JSON');
    memory.set('patch.newChat.last.v1', '{"hostId":1}');
    expect(() => loadLastNewChat()).toThrow('no hostId/folder');
  });
});
