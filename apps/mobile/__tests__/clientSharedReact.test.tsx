import React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { useLinkWait, useSignInStore } from '@patch/client';
import { linkWait } from '@patch/wire';

// A second React or zustand inside @patch/client makes these throw "Invalid hook call",
// or leaves the store updating without the app's components hearing of it.
function Probe() {
  const requests = useSignInStore((s) => s.requests);
  const waiting = useLinkWait();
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
      linkWait.set(true);
    });
    expect(root.toJSON()).toBe('1 request(s), waiting');
    act(() => {
      useSignInStore.getState().reset();
      linkWait.set(false);
      root.unmount();
    });
  });
});
