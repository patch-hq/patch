import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { newRow, useChatStore, usePresenceStore, useScreenSession } from '@patch/client';

const session = { driver: 'agent' as const, since: 1, action: 'Clicking' };

describe('useScreenSession', () => {
  beforeEach(() => {
    useChatStore.setState((s) => ({
      ...s,
      chats: { c1: { ...newRow('c1', 'h1', ''), screen: session } },
    }));
  });

  it('shows the session while the host is online, hides it offline, and has it back on return', () => {
    act(() => usePresenceStore.getState().setHostOnline('h1', true));
    const { result } = renderHook(() => useScreenSession('c1'));
    expect(result.current).toEqual(session);
    act(() => usePresenceStore.getState().setHostOnline('h1', false));
    expect(result.current).toBeNull();
    act(() => usePresenceStore.getState().setHostOnline('h1', true));
    expect(result.current).toEqual(session);
  });
});
