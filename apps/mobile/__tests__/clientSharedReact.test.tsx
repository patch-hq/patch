import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { useLinkDown, usePresenceStore, useSignInStore } from '@patch/client';

// A second React or zustand inside @patch/client makes these throw "Invalid hook call",
// or leaves the store updating without the app's components hearing of it.
function Probe() {
  const requests = useSignInStore((s) => s.requests);
  const waiting = useLinkDown();
  return <>{`${requests.length} request(s), ${waiting ? 'waiting' : 'linked'}`}</>;
}

describe('@patch/client inside the mobile app', () => {
  it('renders the app React through the package hooks and store', () => {
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(<Probe />);
    });
    expect(root.toJSON()).toBe('0 request(s), linked');
    act(() => {
      useSignInStore.getState().add({ id: 'a', label: 'a', expiresAt: 1 });
      usePresenceStore.getState().setConnection('reconnecting');
    });
    expect(root.toJSON()).toBe('1 request(s), waiting');
    act(() => {
      useSignInStore.getState().reset();
      usePresenceStore.getState().setConnection('connected');
      root.unmount();
    });
  });
});
