import { describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../src/index.js';
import { changeKinds } from '../src/changes/kinds.js';

const signal = new AbortController().signal;
const body = {
  head: 'h',
  patches: [
    { id: 'b', body: { trigger: 1 } },
    { id: 'c', body: { trigger: 2 } },
  ],
  deletes: ['x', 'y'],
};

describe('job.sequence', () => {
  it('goes by the head job, writes the steps in order, then the removed ones', async () => {
    const calls: string[] = [];
    vi.spyOn(api, 'patchJob').mockImplementation(async (id) => void calls.push(`patch ${id}`));
    vi.spyOn(api, 'deleteJob').mockImplementation(async (id) => void calls.push(`delete ${id}`));
    expect(changeKinds['job.sequence'].lane(body)).toBe('h');
    await changeKinds['job.sequence'].send(body, signal);
    expect(calls).toEqual(['patch b', 'patch c', 'delete x', 'delete y']);
  });

  it('sent again after a part went, a delete already done is not a refusal', async () => {
    vi.spyOn(api, 'patchJob').mockResolvedValue({});
    vi.spyOn(api, 'deleteJob')
      .mockRejectedValueOnce(new ApiError(404, 'job not found', null))
      .mockResolvedValueOnce({});
    await expect(changeKinds['job.sequence'].send(body, signal)).resolves.toBeUndefined();
  });

  it('stops at the first refusal', async () => {
    const patch = vi.spyOn(api, 'patchJob').mockRejectedValue(new ApiError(400, 'no', null));
    const del = vi.spyOn(api, 'deleteJob').mockResolvedValue({});
    await expect(changeKinds['job.sequence'].send(body, signal)).rejects.toThrow('no');
    expect(patch).toHaveBeenCalledTimes(1);
    expect(del).not.toHaveBeenCalled();
  });
});
