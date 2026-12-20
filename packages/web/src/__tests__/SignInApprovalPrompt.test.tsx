import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { SignInContext } from '@patch/wire';
import { SignInApprovalPrompt } from '../components/SignInApprovalPrompt.js';
import { api, ApiError } from '../api/rest.js';
import { useSignInStore } from '@patch/client';
import { usePresenceStore } from '../stores/presenceStore.js';

beforeEach(() => {
  useSignInStore.getState().reset();
  usePresenceStore.getState().setIdentity('acct', 'srf');
  // The server lists the requests it has put to this surface, and these tests put them in the store.
  vi.spyOn(api, 'signInPending').mockImplementation(async () => ({
    requests: useSignInStore.getState().requests as never,
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ctx = (over: Partial<SignInContext> = {}): SignInContext =>
  ({ relation: 'same-network', requestedAt: Date.now(), ...over }) as SignInContext;

const soon = (): number => Date.now() + 60_000;

describe('SignInApprovalPrompt', () => {
  it('renders nothing with no request', async () => {
    render(<SignInApprovalPrompt />);
    await waitFor(() => expect(api.signInPending).toHaveBeenCalled());
    expect(screen.queryByTestId('signin-prompt')).toBeNull();
  });

  it('pops up for a live request, and Allow shows the code', async () => {
    const approve = vi
      .spyOn(api, 'signInApprove')
      .mockResolvedValue({ code: '482913', label: 'Chrome on Mac' });
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore.getState().add({ id: 'r1', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    expect((await screen.findByTestId('signin-prompt')).textContent).toContain(
      'Sign in on Chrome on a Mac?',
    );
    fireEvent.click(screen.getByTestId('signin-allow'));
    expect((await screen.findByTestId('signin-code-value')).textContent).toBe('482913');
    expect(approve).toHaveBeenCalledWith('r1');
    fireEvent.click(screen.getByTestId('signin-done'));
    expect(screen.queryByTestId('signin-code')).toBeNull();
  });

  it('Deny turns it away and dismisses the prompt', async () => {
    const deny = vi.spyOn(api, 'signInDeny').mockResolvedValue({ ok: true });
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore.getState().add({ id: 'r2', label: 'Firefox on Linux', expiresAt: soon() }),
    );
    fireEvent.click(await screen.findByTestId('signin-deny'));
    await waitFor(() => expect(screen.queryByTestId('signin-prompt')).toBeNull());
    expect(deny).toHaveBeenCalledWith('r2');
  });

  it('picks up a request made while it was away', async () => {
    vi.spyOn(api, 'signInPending').mockResolvedValue({
      requests: [{ id: 'r3', label: 'Safari on iOS', expiresAt: soon(), context: ctx() }],
    });
    render(<SignInApprovalPrompt />);
    expect((await screen.findByTestId('signin-prompt')).textContent).toContain(
      'Safari on an iOS device',
    );
  });

  it('drops a request the server no longer lists', async () => {
    useSignInStore.getState().replace([{ id: 'r5', label: 'x', expiresAt: soon() }], 0);
    vi.spyOn(api, 'signInPending').mockResolvedValue({ requests: [] });
    render(<SignInApprovalPrompt />);
    await waitFor(() => expect(useSignInStore.getState().requests).toEqual([]));
    expect(screen.queryByTestId('signin-prompt')).toBeNull();
  });

  it('shows a failed answer instead of swallowing it', async () => {
    vi.spyOn(api, 'signInApprove').mockRejectedValue(new Error('no such pending sign-in request'));
    render(<SignInApprovalPrompt />);
    act(() => useSignInStore.getState().add({ id: 'r4', label: 'x', expiresAt: soon() }));
    fireEvent.click(await screen.findByTestId('signin-allow'));
    expect((await screen.findByTestId('signin-error')).textContent).toMatch(/no such pending/);
  });

  it('a request that no longer exists closes the sheet without an error', async () => {
    vi.spyOn(api, 'signInApprove').mockRejectedValue(
      new ApiError(404, 'no such pending sign-in request', null),
    );
    vi.spyOn(api, 'signInPending').mockResolvedValue({ requests: [] });
    render(<SignInApprovalPrompt />);
    act(() => useSignInStore.getState().add({ id: 'r5', label: 'x', expiresAt: soon() }));
    fireEvent.click(await screen.findByTestId('signin-allow'));
    await waitFor(() => expect(screen.queryByTestId('signin-prompt')).toBeNull());
    expect(screen.queryByTestId('signin-error')).toBeNull();
  });

  it('a failed pending check logs and shows no popup, then recovers on a later good check', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending = vi.spyOn(api, 'signInPending').mockRejectedValue(new Error('HTTP 502'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<SignInApprovalPrompt />);
      await waitFor(() => expect(logged).toHaveBeenCalled());
      expect(String(logged.mock.calls[0]?.join(' '))).toMatch(/sign-in requests.*HTTP 502/);
      expect(screen.queryByTestId('signin-prompt')).toBeNull();

      pending.mockResolvedValue({
        requests: [{ id: 'r9', label: 'Firefox', expiresAt: soon(), context: ctx() }],
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(await screen.findByTestId('signin-allow')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says it is the home network when the address is one of the account's own", async () => {
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore
        .getState()
        .add({ id: 'c1', label: 'Chrome on Mac', expiresAt: soon(), context: ctx() }),
    );
    expect((await screen.findByTestId('signin-detail')).textContent).toBe(
      'On your home network · just now',
    );
  });

  it('names the country of a different network', async () => {
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore.getState().add({
        id: 'c2',
        label: 'Chrome on Mac',
        expiresAt: soon(),
        context: ctx({ relation: 'same-country', country: 'United Kingdom' } as never),
      }),
    );
    expect((await screen.findByTestId('signin-detail')).textContent).toBe(
      'Different network · United Kingdom · just now',
    );
  });

  it('warns about an unfamiliar country and makes Deny the primary button', async () => {
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore.getState().add({
        id: 'c4',
        label: 'Chrome on Mac',
        expiresAt: soon(),
        context: ctx({ relation: 'unfamiliar-country', country: 'Peru' } as never),
      }),
    );
    expect((await screen.findByTestId('signin-title')).textContent).toBe(
      'Someone is trying to sign in from Peru',
    );
    expect(screen.getByTestId('signin-prompt').className).toContain('warning');
    expect(screen.getByTestId('signin-deny').className).not.toContain('quiet');
    expect(screen.getByTestId('signin-allow').className).toContain('quiet');
  });

  it('Cancel sign-in withdraws an approved request and closes the code', async () => {
    vi.spyOn(api, 'signInApprove').mockResolvedValue({ code: '482913', label: 'Chrome on Mac' });
    const deny = vi.spyOn(api, 'signInDeny').mockResolvedValue({ ok: true });
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore.getState().add({ id: 'r6', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    fireEvent.click(await screen.findByTestId('signin-allow'));
    fireEvent.click(await screen.findByTestId('signin-cancel'));
    await waitFor(() => expect(screen.queryByTestId('signin-code')).toBeNull());
    expect(deny).toHaveBeenCalledWith('r6');
  });

  it('keeps the code up and says so when cancelling fails', async () => {
    vi.spyOn(api, 'signInApprove').mockResolvedValue({ code: '482913', label: 'Chrome on Mac' });
    vi.spyOn(api, 'signInDeny').mockRejectedValue(new Error('HTTP 500'));
    render(<SignInApprovalPrompt />);
    act(() =>
      useSignInStore.getState().add({ id: 'r7', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    fireEvent.click(await screen.findByTestId('signin-allow'));
    fireEvent.click(await screen.findByTestId('signin-cancel'));
    expect((await screen.findByTestId('signin-error')).textContent).toBe('HTTP 500');
    expect(screen.getByTestId('signin-code-value').textContent).toBe('482913');
  });

  it('fetches the context for a live request that arrived without it', async () => {
    const pending = vi.spyOn(api, 'signInPending').mockResolvedValue({
      requests: [{ id: 'c3', label: 'Chrome on Mac', expiresAt: soon(), context: ctx() }],
    });
    render(<SignInApprovalPrompt />);
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
    act(() =>
      useSignInStore.getState().add({ id: 'c3', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    expect(screen.getByTestId('signin-detail').textContent).toBe('Loading where this came from…');
    await waitFor(() =>
      expect(screen.getByTestId('signin-detail').textContent).toBe(
        'On your home network · just now',
      ),
    );
    expect(pending).toHaveBeenCalledTimes(2);
  });
});
