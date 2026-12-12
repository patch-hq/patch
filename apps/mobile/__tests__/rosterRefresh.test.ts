// A roster refresh the network never carried waits for the link; an HTTP answer is still shown.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signalLinkBack } from '@patch/wire';

const listChats = vi.hoisted(() => vi.fn());
vi.mock('../src/api/rest', () => ({ api: { listChats } }));

import { refreshRoster } from '../src/lib/rosterRefresh';
import { useUiStore } from '../src/stores/uiStore';

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  listChats.mockReset();
  useUiStore.setState({ errors: [] });
});

describe('refreshRoster', () => {
  it('shows no error during an outage and refreshes once the link is back', async () => {
    listChats
      .mockRejectedValueOnce(
        new TypeError(
          'fetch failed: java.net.UnknownHostException: Unable to resolve host "patch.example"',
        ),
      )
      .mockResolvedValueOnce({ chats: [] });
    const done = refreshRoster();
    await tick();
    expect(listChats).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toEqual([]);
    signalLinkBack();
    await done;
    expect(listChats).toHaveBeenCalledTimes(2);
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('still shows a real HTTP 500', async () => {
    listChats.mockRejectedValueOnce(Object.assign(new Error('internal'), { status: 500 }));
    await refreshRoster();
    expect(listChats).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});
