// What a path typed into Files is on the host (spec/15 § Files).

import { ApiError, api } from '@patch/client';

/** Whether `path` is a folder or a file on `hostId`; rejects with the host's reason when it is neither. */
export async function kindOf(hostId: string, path: string): Promise<'dir' | 'file'> {
  try {
    await api.hostFilesList(hostId, path);
    return 'dir';
  } catch (err) {
    if (err instanceof ApiError && err.code === 'not_a_directory') return 'file';
    throw err;
  }
}
