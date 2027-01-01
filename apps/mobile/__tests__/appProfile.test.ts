import { describe, expect, it } from 'vitest';
import * as Application from 'expo-application';
import {
  PATCH_VOICE,
  PHONE_PROFILE,
  appName,
  clientType,
  deviceIdFor,
  homeRoute,
  onCallScreen,
  setAppProfile,
  thisApp,
  unpairedRoute,
  type AppProfile,
} from '../src/lib/appProfile';

describe('the phone app profile', () => {
  it('is what a bundle is when its entry file sets none', () => {
    expect(appName()).toBe('Patch');
    expect(clientType()).toBe('surface-mobile');
    expect(deviceIdFor('abc')).toBe('abc');
    expect(homeRoute()).toBe('/(tabs)/chats');
    expect(unpairedRoute()).toBe('/pair');
    expect(thisApp()).toMatchObject({ sidecar: 'android-latest.json', stem: 'patch' });
    expect(thisApp().id).toBe(Application.applicationId);
    expect(onCallScreen('/chats/c1', 'c1')).toBe(true);
  });

  it('knows Patch Voice only as a package it installs and hands a code to', () => {
    expect(PATCH_VOICE).toEqual({
      id: 'dev.patchhq.voice',
      name: 'Patch Voice',
      sidecar: 'android-voice-latest.json',
      stem: 'patch-voice',
    });
  });

  it('takes another app’s profile only before anything has read one', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const fresh = await import('../src/lib/appProfile');
    const other: AppProfile = {
      ...PHONE_PROFILE,
      clientType: 'surface-voice-app',
      deviceIdPrefix: 'x:',
    };
    fresh.setAppProfile(other);
    expect(fresh.deviceIdFor('a')).toBe('x:a');
    expect(() => fresh.setAppProfile({ ...other })).toThrow(/already read/);
    expect(typeof setAppProfile).toBe('function');
  });
});
