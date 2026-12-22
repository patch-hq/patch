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

  it.each([
    ['home network', { relation: 'same-network', requestedAt: t } as const],
    [
      'another network',
      { relation: 'same-country', requestedAt: t, country: 'United Kingdom' } as const,
    ],
    ['not judged', { relation: 'unknown', requestedAt: t, note: 'Lookup is off' } as const],
    ['not loaded yet', undefined],
  ])('names the device in one title: %s', (_name, context) => {
    expect(signInPrompt(label, context)).toEqual({
      title: 'Chrome on Mac wants to sign in',
      warning: false,
    });
  });

  it('makes the title the warning for a country none of the devices are in', () => {
    expect(
      signInPrompt(label, { relation: 'unfamiliar-country', requestedAt: t, country: 'Peru' }),
    ).toEqual({ title: 'Sign-in from Peru', warning: true });
  });
});
