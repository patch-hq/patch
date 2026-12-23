import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../src/chat/store.js';
import * as platformModule from '../src/platform.js';
import { api } from '../src/rest/endpoints/index.js';
import { TRUST_CONFIRM_MS, trustChatFolder } from '../src/lib/trustFolder.js';

const error = vi.fn();
const state = (folderUntrusted: boolean, lastUpdated: number) =>
  useChatStore
    .getState()
    .applyEvents([
      { type: 'chat.state', chatId: 'c1', permissionMode: 'auto', lastUpdated, folderUntrusted },
    ]);

beforeEach(() => {
  vi.useFakeTimers();
  useChatStore.getState()._reset();
  vi.spyOn(platformModule, 'platform').mockReturnValue({
    toast: { error },
  } as unknown as ReturnType<typeof platformModule.platform>);
  vi.spyOn(api, 'trustChatFolder').mockResolvedValue(undefined);
  state(true, 1);
  error.mockClear();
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
    expect(error).not.toHaveBeenCalled();
  });

  it('shows a refusal from the server', async () => {
    vi.mocked(api.trustChatFolder).mockRejectedValue(new Error('offline'));
    await trustChatFolder('c1');
    expect(error).toHaveBeenCalledOnce();
  });

  it('shows a host that never confirms', async () => {
    const done = trustChatFolder('c1');
    await vi.advanceTimersByTimeAsync(TRUST_CONFIRM_MS);
    await done;
    expect(error).toHaveBeenCalledOnce();
  });
});
