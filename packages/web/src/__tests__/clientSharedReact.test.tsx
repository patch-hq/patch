import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLinkDown, usePresenceStore, useSignInStore } from '@patch/client';

// A second React or zustand inside @patch/client makes these throw "Invalid hook call",
// or leaves the store updating without the app's components hearing of it.
function Probe() {
  const requests = useSignInStore((s) => s.requests);
  const waiting = useLinkDown();
  return (
    <p>
      {requests.length} request(s), {waiting ? 'waiting' : 'linked'}
    </p>
  );
}

describe('@patch/client inside the web app', () => {
  it('renders the app React through the package hooks and store', () => {
    render(<Probe />);
    expect(screen.getByText('0 request(s), linked')).toBeTruthy();
    act(() => {
      useSignInStore.getState().add({ id: 'a', label: 'a', expiresAt: 1 });
      usePresenceStore.getState().setConnection('reconnecting');
    });
    expect(screen.getByText('1 request(s), waiting')).toBeTruthy();
    act(() => {
      useSignInStore.getState().reset();
      usePresenceStore.getState().setConnection('connected');
    });
  });
});
