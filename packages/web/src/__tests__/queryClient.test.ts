import { QueryObserver, onlineManager } from '@tanstack/react-query';
import { usePresenceStore } from '@patch/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../lib/queryClient.js';

afterEach(() => onlineManager.setOnline(true));

describe('the web query client', () => {
  it('reads while the browser says it is offline: the request layer holds a read, not the browser flag', async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    const data = await client.fetchQuery({ queryKey: ['x'], queryFn: async () => 'answer' });
    expect(data).toBe('answer');
  });

  it('asks a read that was refused while the link was down once more when the link is back', async () => {
    usePresenceStore.getState().setConnection('offline');
    const client = createQueryClient();
    let up = false;
    const read = vi.fn(async () => {
      if (!up) throw new Error('down');
      return 'answer';
    });
    const watch = new QueryObserver(client, { queryKey: ['y'], queryFn: read, retry: false });
    const stop = watch.subscribe(() => undefined);
    await vi.waitFor(() => expect(watch.getCurrentResult().status).toBe('error'));
    up = true;
    usePresenceStore.getState().setConnection('connected');
    await vi.waitFor(() => expect(watch.getCurrentResult().data).toBe('answer'));
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });
});
