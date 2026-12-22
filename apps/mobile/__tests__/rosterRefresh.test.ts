// A roster refresh the network never carried waits for the link; an HTTP answer is still shown.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const listChats = vi.hoisted(() => vi.fn());
vi.mock('../src/api/rest', () => ({ api: { listChats } }));

import { refreshRoster } from '../src/lib/rosterRefresh';
import { useUiStore } from '../src/stores/uiStore';

beforeEach(() => {
  listChats.mockReset();
  useUiStore.setState({ errors: [] });
});

describe('refreshRoster', () => {
  it('still shows a real HTTP 500', async () => {
    listChats.mockRejectedValueOnce(Object.assign(new Error('internal'), { status: 500 }));
    await refreshRoster();
    expect(listChats).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });
});
