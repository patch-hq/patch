import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../lib/queryClient.js';

afterEach(() => onlineManager.setOnline(true));

describe('the web query client', () => {
  it('reads while the browser says it is offline: the request layer holds a read, not the browser flag', async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    const data = await client.fetchQuery({ queryKey: ['x'], queryFn: async () => 'answer' });
    expect(data).toBe('answer');
  });
});
