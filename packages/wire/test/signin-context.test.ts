import { describe, expect, it } from 'vitest';
import { signInDeviceName, signInPrompt } from '../src/signin-context.js';

describe('signInDeviceName', () => {
  it.each([
    ['Chrome on Mac', 'Chrome on a Mac'],
    ['the Patch app on Mac', 'the Patch app on a Mac'],
    ['Firefox on Windows', 'Firefox on a Windows PC'],
    ['Chrome on Linux', 'Chrome on a Linux PC'],
    ['Chrome on Android', 'Chrome on an Android device'],
    ['Safari on iOS', 'Safari on an iOS device'],
    ['Edge', 'Edge'],
  ])('%s', (label, expected) => {
    expect(signInDeviceName(label)).toBe(expected);
  });
});

describe('signInPrompt', () => {
  const t = 1_000_000;
  const label = 'Chrome on Mac';

  it('says it is the home network', () => {
    expect(signInPrompt(label, { relation: 'same-network', requestedAt: t }, t)).toEqual({
      title: 'Sign in on Chrome on a Mac?',
      detail: 'On your home network · just now',
      warning: false,
    });
  });

  it('names the country of a different network and how long ago', () => {
    const p = signInPrompt(
      label,
      { relation: 'same-country', requestedAt: t, country: 'United Kingdom' },
      t + 2 * 60_000,
    );
    expect(p.detail).toBe('Different network · United Kingdom · 2 min ago');
    expect(p.warning).toBe(false);
  });

  it('warns about a country none of the devices are in', () => {
    expect(
      signInPrompt(label, { relation: 'unfamiliar-country', requestedAt: t, country: 'Peru' }, t),
    ).toEqual({
      title: 'Someone is trying to sign in from Peru',
      detail: "None of your devices are there. If this isn't you, deny it.",
      warning: true,
    });
  });

  it('gives the reason when the network could not be judged', () => {
    expect(
      signInPrompt(label, { relation: 'unknown', requestedAt: t, note: 'Lookup is off' }, t),
    ).toMatchObject({ detail: 'Lookup is off', warning: false });
  });

  it('says it is loading before the context arrives', () => {
    expect(signInPrompt(label, undefined, t).detail).toBe('Loading where this came from…');
  });
});
