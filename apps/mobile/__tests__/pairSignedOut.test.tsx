// Being signed out has to LOOK like being signed out.
//
// When the server refuses this surface's credential the app goes back to
// pairing — but a sign-in screen appearing with no explanation is its own kind
// of confusing. It says what happened, so "link this device again" reads as an
// instruction rather than something the user has to infer from a QR scanner
// they didn't ask for.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, hasText, findHost, byTestId, actSync } from './testUtils/render';
import { usePresenceStore } from '../src/stores/presenceStore';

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
    expect(hasText(tree.root, 'Signed out')).toBe(true);
    // The server's own code is turned into words, never printed.
    expect(hasText(tree.root, 'no longer recognises it')).toBe(true);
    expect(hasText(tree.root, 'invalid credential')).toBe(false);
  }, 30_000);

  it.each([
    ['surface revoked', 'removed from your linked devices'],
    ['revoked', 'removed from your linked devices'],
    ['surface merged into the same device', 'linked again'],
    ['session expired', 'ran out and could not be renewed'],
    ['no account', 'reset on your computer'],
    ['something new', 'Patch refused its sign-in.'],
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
    expect(hasText(tree.root, 'Signed out')).toBe(true);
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
