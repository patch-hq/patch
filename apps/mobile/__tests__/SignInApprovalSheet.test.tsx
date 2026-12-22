// The phone half of "sign in from another device", on the shared flow and the
// app's Dialog: "<device> wants to sign in" with Deny and Allow, the code in
// boxes, then "<device> is signed in", which closes by itself.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderRN, findHost, byTestId, hasText, actAsync, actSync } from './testUtils/render';
import { SignInApprovalSheet } from '../src/components/SignInApprovalSheet';
import {
  ApiError,
  SIGNED_IN_SHOWN_MS,
  signInApi,
  usePresenceStore,
  useSignInStore,
} from '@patch/client';

const soon = (): number => Date.now() + 60_000;

beforeEach(() => {
  useSignInStore.getState().reset();
  usePresenceStore.getState().setIdentity('acct', 'srf');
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const press = (r: ReturnType<typeof renderRN>, id: string) =>
  actAsync(async () => {
    findHost(r.root, byTestId(id)).props.onPress();
  });

async function shown(id = 'r1', context?: unknown) {
  const r = renderRN(<SignInApprovalSheet />);
  await actAsync(async () => {});
  actSync(() =>
    useSignInStore.getState().add({
      id,
      label: 'Chrome on Mac',
      expiresAt: soon(),
      ...(context !== undefined ? { context: context as never } : {}),
    }),
  );
  await actAsync(async () => {});
  return r;
}

describe('SignInApprovalSheet', () => {
  it('renders nothing with no request', async () => {
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    expect(r.toJSON()).toBeNull();
  });

  it('asks in one title, and Allow shows the code in six boxes', async () => {
    const r = await shown();
    expect(hasText(r.root, 'Chrome on Mac wants to sign in')).toBe(true);
    await press(r, 'signin-allow');
    expect(signInApi.signInApprove).toHaveBeenCalledWith('r1');
    expect(hasText(r.root, 'Code for Chrome on Mac')).toBe(true);
    expect(findHost(r.root, byTestId('signin-code')).props.accessibilityLabel).toBe(
      'Code for Chrome on Mac 482913',
    );
  });

  it('the device signing in shows it, then closes by itself', async () => {
    const r = await shown();
    await press(r, 'signin-allow');
    vi.useFakeTimers();
    actSync(() => {
      useSignInStore.getState().resolved('r1', 'approved');
      useSignInStore.getState().resolved('r1', 'signed-in');
    });
    expect(hasText(r.root, 'Chrome on Mac is signed in')).toBe(true);
    actSync(() => vi.advanceTimersByTime(SIGNED_IN_SHOWN_MS));
    expect(r.toJSON()).toBeNull();
  });

  it('× on the code withdraws the approval', async () => {
    const r = await shown();
    await press(r, 'signin-allow');
    await press(r, 'signin-cancel');
    expect(signInApi.signInDeny).toHaveBeenCalledWith('r1');
    expect(r.toJSON()).toBeNull();
  });

  it('Deny turns it away', async () => {
    const r = await shown();
    await press(r, 'signin-deny');
    expect(signInApi.signInDeny).toHaveBeenCalledWith('r1');
    expect(r.toJSON()).toBeNull();
  });

  it('shows a failed answer, and × dismisses it', async () => {
    vi.mocked(signInApi.signInApprove).mockRejectedValue(new Error('server down'));
    const r = await shown();
    await press(r, 'signin-allow');
    expect(hasText(r.root, 'server down')).toBe(true);
    await press(r, 'signin-cancel');
    expect(hasText(r.root, 'server down')).toBe(false);
  });

  it('a request that no longer exists closes without an error', async () => {
    vi.mocked(signInApi.signInApprove).mockRejectedValue(new ApiError(404, 'gone', null));
    const r = await shown();
    vi.mocked(signInApi.signInPending).mockResolvedValue({ requests: [] });
    await press(r, 'signin-allow');
    expect(r.toJSON()).toBeNull();
  });

  it('a failed pending check logs and shows nothing', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(signInApi.signInPending).mockRejectedValue(new Error('HTTP 502'));
    const r = renderRN(<SignInApprovalSheet />);
    await actAsync(async () => {});
    expect(logged.mock.calls.map((call) => call.join(' ')).join('\n')).toMatch(
      /sign-in requests.*HTTP 502/,
    );
    expect(r.toJSON()).toBeNull();
  });

  it('an unfamiliar country is the title, in red, and Deny leads', async () => {
    const r = await shown('w1', {
      relation: 'unfamiliar-country',
      requestedAt: Date.now(),
      country: 'Peru',
    });
    expect(hasText(r.root, 'Sign-in from Peru')).toBe(true);
    expect(findHost(r.root, byTestId('signin-deny')).props.style.backgroundColor).not.toBe(
      findHost(r.root, byTestId('signin-allow')).props.style.backgroundColor,
    );
  });
});
