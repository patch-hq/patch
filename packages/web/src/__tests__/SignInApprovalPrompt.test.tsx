// The approving device's dialog (spec/14 § Pairing screen), on the shared
// Modal: "<device> wants to sign in" with Deny and Allow, the code in boxes,
// and "<device> is signed in", which closes by itself.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { SignInContext } from '@patch/wire';
import { SignInApprovalPrompt } from '../components/SignInApprovalPrompt.js';
import {
  ApiError,
  SIGNED_IN_SHOWN_MS,
  signInApi,
  usePresenceStore,
  useSignInStore,
} from '@patch/client';

beforeEach(() => {
  useSignInStore.getState().reset();
  usePresenceStore.getState().setIdentity('acct', 'srf');
  // The server lists the requests it has put to this surface, and these tests put them in the store.
  vi.spyOn(signInApi, 'signInPending').mockImplementation(async () => ({
    requests: useSignInStore.getState().requests as never,
  }));
  vi.spyOn(signInApi, 'signInApprove').mockResolvedValue({
    code: '482913',
    label: 'Chrome on Mac',
  });
  vi.spyOn(signInApi, 'signInDeny').mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ctx = (over: Partial<SignInContext> = {}): SignInContext =>
  ({ relation: 'same-network', requestedAt: Date.now(), ...over }) as SignInContext;
const soon = (): number => Date.now() + 60_000;
const add = (id = 'r1', context: SignInContext | null = ctx()) =>
  act(() =>
    useSignInStore
      .getState()
      .add({ id, label: 'Chrome on Mac', expiresAt: soon(), ...(context ? { context } : {}) }),
  );

describe('SignInApprovalPrompt', () => {
  it('renders nothing with no request', async () => {
    render(<SignInApprovalPrompt />);
    await waitFor(() => expect(signInApi.signInPending).toHaveBeenCalled());
    expect(screen.queryByTestId('signin-prompt')).toBeNull();
  });

  it('asks in one title with Deny and Allow, Allow leading and neither focused', async () => {
    render(<SignInApprovalPrompt />);
    add();
    expect(await screen.findByTestId('signin-title')).toHaveTextContent(
      'Chrome on Mac wants to sign in',
    );
    expect(screen.getByTestId('signin-prompt')).toHaveAttribute('role', 'dialog');
    expect(screen.getByTestId('signin-allow')).toHaveClass('btn-primary');
    expect(screen.getByTestId('signin-prompt')).toHaveFocus();
  });

  it('Allow shows the code in boxes; the device signing in shows it, then closes', async () => {
    render(<SignInApprovalPrompt />);
    add();
    fireEvent.click(await screen.findByTestId('signin-allow'));
    const code = await screen.findByTestId('signin-code-value');
    expect(code).toHaveAttribute('aria-label', 'Code for Chrome on Mac 482913');
    expect(code.querySelectorAll('.cell')).toHaveLength(6);
    expect(screen.getByTestId('signin-code')).toHaveTextContent('Code for Chrome on Mac');

    vi.useFakeTimers();
    act(() => {
      useSignInStore.getState().resolved('r1', 'approved');
      useSignInStore.getState().resolved('r1', 'signed-in');
    });
    expect(screen.getByTestId('signin-done')).toHaveTextContent('Chrome on Mac is signed in');
    act(() => vi.advanceTimersByTime(SIGNED_IN_SHOWN_MS));
    expect(screen.queryByTestId('signin-done')).toBeNull();
  });

  it('× on the code withdraws the approval', async () => {
    render(<SignInApprovalPrompt />);
    add();
    fireEvent.click(await screen.findByTestId('signin-allow'));
    fireEvent.click(await screen.findByTestId('signin-cancel'));
    await waitFor(() => expect(screen.queryByTestId('signin-code')).toBeNull());
    expect(signInApi.signInDeny).toHaveBeenCalledWith('r1');
  });

  it('Deny turns it away', async () => {
    render(<SignInApprovalPrompt />);
    add();
    fireEvent.click(await screen.findByTestId('signin-deny'));
    await waitFor(() => expect(screen.queryByTestId('signin-prompt')).toBeNull());
    expect(signInApi.signInDeny).toHaveBeenCalledWith('r1');
  });

  it('a request from an unfamiliar country is the title, and Deny leads', async () => {
    render(<SignInApprovalPrompt />);
    add('w1', ctx({ relation: 'unfamiliar-country', country: 'Peru' } as never));
    expect(await screen.findByTestId('signin-title')).toHaveTextContent('Sign-in from Peru');
    expect(screen.getByTestId('signin-title')).toHaveClass('warn');
    expect(screen.getByTestId('signin-deny')).toHaveClass('btn-danger');
    expect(screen.getByTestId('signin-prompt')).toHaveFocus();
  });

  it('a failed answer is shown, and can be dismissed', async () => {
    vi.mocked(signInApi.signInDeny).mockRejectedValue(new Error('server down'));
    render(<SignInApprovalPrompt />);
    add();
    fireEvent.click(await screen.findByTestId('signin-deny'));
    expect(await screen.findByTestId('signin-error')).toHaveTextContent('server down');
    fireEvent.click(screen.getByTestId('signin-cancel'));
    await waitFor(() => expect(screen.queryByTestId('signin-error')).toBeNull());
  });

  it('a request already gone closes quietly', async () => {
    vi.mocked(signInApi.signInApprove).mockRejectedValue(new ApiError(404, 'gone', {}));
    vi.mocked(signInApi.signInPending).mockResolvedValue({ requests: [] });
    render(<SignInApprovalPrompt />);
    add();
    fireEvent.click(await screen.findByTestId('signin-allow'));
    await waitFor(() => expect(screen.queryByTestId('signin-prompt')).toBeNull());
    expect(screen.queryByTestId('signin-error')).toBeNull();
  });

  it('picks up a request made while it was away', async () => {
    vi.mocked(signInApi.signInPending).mockResolvedValue({
      requests: [{ id: 'p1', label: 'Chrome on Mac', expiresAt: soon(), context: ctx() }],
    });
    render(<SignInApprovalPrompt />);
    expect(await screen.findByTestId('signin-title')).toHaveTextContent('wants to sign in');
  });

  it('fetches where a live request came from', async () => {
    render(<SignInApprovalPrompt />);
    await waitFor(() => expect(signInApi.signInPending).toHaveBeenCalledTimes(1));
    add('l1', null);
    await waitFor(() => expect(signInApi.signInPending).toHaveBeenCalledTimes(2));
  });
});
