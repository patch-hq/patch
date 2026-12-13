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
    expect(hasText(r.root, 'Approve a Patch sign-in from Chrome on a Mac?')).toBe(true);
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

  it('shows where the request came from, with a map, and fetches it when the live event lacks it', async () => {
    const context = {
      requestedAt: Date.now(),
      ip: '203.0.113.7',
      clientType: 'surface-web',
      knownDevice: null,
      place: {
        city: 'Bristol',
        region: 'England',
        country: 'United Kingdom',
        latitude: 51.45,
        longitude: -2.58,
        network: 'Example ISP',
        timezone: 'Europe/London',
      },
      placeNote: null,
    };
    const row = { id: 'c1', label: 'Chrome on Mac', expiresAt: soon() };
    vi.mocked(api.signInPending).mockResolvedValue({ requests: [{ ...row, context }] });
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    await actAsync(async () => {
      useSignInStore.getState().add(row);
    });
    expect(hasText(r.root, 'Bristol, England, United Kingdom')).toBe(true);
    expect(hasText(r.root, 'Example ISP')).toBe(true);
    expect(hasText(r.root, '203.0.113.7')).toBe(true);
    expect(hasText(r.root, 'New to this account')).toBe(true);
  });
});
