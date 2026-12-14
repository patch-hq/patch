// The phone half of "sign in from another device": a request pops up, Allow
// shows the code to type on the new device, Deny turns it away, and a failed
// answer is shown rather than swallowed.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, byLabel, hasText, actAsync, actSync } from './testUtils/render';
import { SignInApprovalSheet } from '../src/components/SignInApprovalSheet';
import { useSignInStore } from '../src/stores/signInStore';
import { usePresenceStore } from '../src/stores/presenceStore';
import { api, ApiError } from '../src/api/rest';

vi.mock('../src/api/rest', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      readonly status: number,
      message: string,
      _body: unknown,
    ) {
      super(message);
    }
  },
  api: { signInPending: vi.fn(), signInApprove: vi.fn(), signInDeny: vi.fn() },
}));

const soon = (): number => Date.now() + 60_000;

beforeEach(() => {
  useSignInStore.getState().reset();
  usePresenceStore.getState().setIdentity('acct', 'srf');
  vi.mocked(api.signInPending).mockResolvedValue({ requests: [] });
  vi.mocked(api.signInApprove).mockReset();
  vi.mocked(api.signInDeny).mockReset();
});

describe('SignInApprovalSheet', () => {
  it('renders nothing with no request', async () => {
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    expect(r.toJSON()).toBeNull();
  });

  it('drops a request the server no longer holds when it next checks', async () => {
    actSync(() =>
      useSignInStore.getState().add({ id: 'gone', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    expect(useSignInStore.getState().requests).toEqual([]);
    expect(r.toJSON()).toBeNull();
  });

  it('shows a request, and Allow reveals the code', async () => {
    vi.mocked(api.signInApprove).mockResolvedValue({ code: '482913', label: 'Chrome on Mac' });
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    actSync(() =>
      useSignInStore.getState().add({ id: 'r1', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    expect(hasText(r.root, 'Sign in on Chrome on a Mac?')).toBe(true);
    await actAsync(async () => {
      findHost(r.root, byLabel('Allow')).props.onPress();
    });
    expect(api.signInApprove).toHaveBeenCalledWith('r1');
    expect(hasText(r.root, '482913')).toBe(true);
    actSync(() => findHost(r.root, byLabel('Done')).props.onPress());
    expect(r.toJSON()).toBeNull();
  });

  it('Deny turns it away and clears it', async () => {
    vi.mocked(api.signInDeny).mockResolvedValue({ ok: true });
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    actSync(() => useSignInStore.getState().add({ id: 'r2', label: 'Firefox', expiresAt: soon() }));
    await actAsync(async () => {
      findHost(r.root, byLabel('Deny')).props.onPress();
    });
    expect(api.signInDeny).toHaveBeenCalledWith('r2');
    expect(r.toJSON()).toBeNull();
  });

  it('shows a failed answer', async () => {
    vi.mocked(api.signInApprove).mockRejectedValue(new Error('no such pending sign-in request'));
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    actSync(() => useSignInStore.getState().add({ id: 'r3', label: 'x', expiresAt: soon() }));
    await actAsync(async () => {
      findHost(r.root, byLabel('Allow')).props.onPress();
    });
    expect(hasText(r.root, 'no such pending sign-in request')).toBe(true);
  });

  it('a request that no longer exists closes the sheet without an error', async () => {
    vi.mocked(api.signInApprove).mockRejectedValue(
      new ApiError(404, 'no such pending sign-in request', null),
    );
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    actSync(() => useSignInStore.getState().add({ id: 'r6', label: 'x', expiresAt: soon() }));
    await actAsync(async () => {
      findHost(r.root, byLabel('Allow')).props.onPress();
    });
    expect(hasText(r.root, 'no such pending sign-in request')).toBe(false);
    expect(r.toJSON()).toBeNull();
  });

  it('a failed pending check logs and shows no sheet', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.signInPending).mockRejectedValue(new Error('HTTP 502'));
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    expect(logged.mock.calls.map((call) => call.join(' ')).join('\n')).toMatch(
      /sign-in requests.*HTTP 502/,
    );
    expect(r.toJSON()).toBeNull();
    logged.mockRestore();
  });

  it('shows the network line, fetching the context when the live event lacks it', async () => {
    const context = {
      relation: 'same-country',
      requestedAt: Date.now(),
      country: 'United Kingdom',
    };
    const row = { id: 'c1', label: 'Chrome on Mac', expiresAt: soon() };
    vi.mocked(api.signInPending).mockResolvedValue({ requests: [{ ...row, context }] });
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    await actAsync(async () => {
      useSignInStore.getState().add(row);
    });
    expect(hasText(r.root, 'Different network · United Kingdom · just now')).toBe(true);
  });

  it('warns about an unfamiliar country', async () => {
    const context = { relation: 'unfamiliar-country', requestedAt: Date.now(), country: 'Peru' };
    vi.mocked(api.signInPending).mockResolvedValue({
      requests: [{ id: 'c2', label: 'Chrome on Mac', expiresAt: soon(), context }],
    });
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    expect(hasText(r.root, 'Someone is trying to sign in from Peru')).toBe(true);
    expect(hasText(r.root, "None of your devices are there. If this isn't you, deny it.")).toBe(
      true,
    );
  });

  it('Cancel sign-in withdraws the approval and clears the code', async () => {
    vi.mocked(api.signInApprove).mockResolvedValue({ code: '482913', label: 'Chrome on Mac' });
    vi.mocked(api.signInDeny).mockResolvedValue({ ok: true });
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    actSync(() =>
      useSignInStore.getState().add({ id: 'r8', label: 'Chrome on Mac', expiresAt: soon() }),
    );
    await actAsync(async () => {
      findHost(r.root, byLabel('Allow')).props.onPress();
    });
    await actAsync(async () => {
      findHost(r.root, byLabel('Cancel sign-in')).props.onPress();
    });
    expect(api.signInDeny).toHaveBeenCalledWith('r8');
    expect(r.toJSON()).toBeNull();
  });
});
