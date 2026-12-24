import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../src/chat/store.js';
import { api } from '../src/rest/endpoints/index.js';
import { TRUST_CONFIRM_MS, trustChatFolder, untrustChatFolder } from '../src/lib/trustFolder.js';
import { toasts } from './memory.js';

const state = (folderUntrusted: boolean, lastUpdated: number) =>
  useChatStore.getState().applyEvents([
    {
      type: 'chat.state',
      chatId: 'c1',
      hostId: 'h1',
      permissionMode: 'auto',
      lastUpdated,
      folderUntrusted,
      feedPos: lastUpdated,
      status: 'active',
    },
  ]);

beforeEach(() => {
  vi.useFakeTimers();
  useChatStore.getState()._reset();
  vi.spyOn(api, 'trustChatFolder').mockResolvedValue(undefined);
  state(true, 1);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('trustChatFolder', () => {
  it('settles quietly once the host reports the folder trusted', async () => {
    const done = trustChatFolder('c1');
    await vi.advanceTimersByTimeAsync(0);
    state(false, 2);
    await done;
    expect(toasts.errors).toEqual([]);
  });

  it('waits through other changes to the list until the host reports it trusted', async () => {
    let settled = false;
    const done = trustChatFolder('c1').then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    state(true, 2);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    state(false, 3);
    await done;
    expect(toasts.errors).toEqual([]);
  });

  it('settles at once when the trust was reported before the server answered', async () => {
    state(false, 2);
    await trustChatFolder('c1');
    expect(toasts.errors).toEqual([]);
  });

  it('shows a refusal from the server', async () => {
    vi.mocked(api.trustChatFolder).mockRejectedValue(new Error('offline'));
    await trustChatFolder('c1');
    expect(toasts.errors).toHaveLength(1);
  });

  it('shows a host that never confirms', async () => {
    const done = trustChatFolder('c1');
    await vi.advanceTimersByTimeAsync(TRUST_CONFIRM_MS);
    await done;
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('untrustChatFolder', () => {
  it('waits for the host to say untrusted', async () => {
    state(false, 10);
    vi.spyOn(api, 'untrustChatFolder').mockResolvedValue(undefined);
    let settled = false;
    const done = untrustChatFolder('c1').then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    state(true, 11);
    await done;
  });

  it('shows a refusal from the server', async () => {
    vi.spyOn(api, 'untrustChatFolder').mockRejectedValue(new Error('offline'));
    await untrustChatFolder('c1');
    expect(toasts.errors).toHaveLength(1);
  });
});
