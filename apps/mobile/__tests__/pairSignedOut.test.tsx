// Being signed out has to LOOK like being signed out.
//
// When the server refuses this surface's credential the app goes back to
// pairing — but a sign-in screen appearing with no explanation is its own kind
// of confusing. It says what happened, so "link this device again" reads as an
// instruction rather than something the user has to infer from a QR scanner
// they didn't ask for.

import { usePresenceStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, hasText, findHost, byTestId, actSync } from './testUtils/render';

vi.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: true }, vi.fn()],
}));

beforeEach(() => {
  usePresenceStore.getState().setAuthRejected(null);
  usePresenceStore.getState().setConnection('connecting');
});

describe('the pairing screen after a refusal', () => {
  it('says the device was signed out, and why', async () => {
    usePresenceStore.getState().setAuthRejected('invalid credential');
    const Pair = (await import('../app/pair')).default;
    const tree = renderRN(<Pair />);
    // The server's own code is turned into a short title, never printed.
    expect(hasText(tree.root, 'Sign-in not recognised')).toBe(true);
    expect(hasText(tree.root, 'invalid credential')).toBe(false);
  }, 30_000);

  it.each([
    ['surface revoked', 'This phone was removed'],
    ['revoked', 'This phone was removed'],
    ['surface merged into the same device', 'Replaced by a newer sign-in'],
    ['session expired', 'Sign-in expired'],
    ['no account', 'Patch was reset'],
    ['something new', 'Signed out'],
  ])('puts %s in words', async (reason, words) => {
    usePresenceStore.getState().setAuthRejected(reason);
    const Pair = (await import('../app/pair')).default;
    const tree = renderRN(<Pair />);
    expect(hasText(tree.root, words)).toBe(true);
    expect(hasText(tree.root, reason)).toBe(false);
  });

  it('says it on the scanner too', async () => {
    usePresenceStore.getState().setAuthRejected('invalid credential');
    const Pair = (await import('../app/pair')).default;
    const tree = renderRN(<Pair />);
    actSync(() => {
      findHost(tree.root, byTestId('pair-scan')).props.onPress();
    });
    expect(hasText(tree.root, 'Sign-in not recognised')).toBe(true);
  });

  it('says nothing when the phone was never linked', async () => {
    usePresenceStore.getState().setAuthRejected('this device is not linked yet');
    const Pair = (await import('../app/pair')).default;
    const tree = renderRN(<Pair />);
    expect(hasText(tree.root, 'Signed out')).toBe(false);
  });

  it('says nothing of the sort on an ordinary first-time pairing', async () => {
    const Pair = (await import('../app/pair')).default;
    const tree = renderRN(<Pair />);
    expect(hasText(tree.root, 'Signed out')).toBe(false);
  });
});
