import { afterEach, describe, expect, it } from 'vitest';
import * as Application from 'expo-application';
import {
  apkSidecar,
  apkStem,
  appName,
  clientType,
  deviceIdFor,
  homeRoute,
  isVoiceApp,
  onCallScreen,
  unpairedRoute,
} from '../src/lib/appVariant';
import { isVoiceRoute, voiceRouteRedirect } from '../src/voice/routes';
import { voiceFollowIds } from '../src/voice/follow';

const setId = (id: string | null): void =>
  (Application as unknown as { __setApplicationId(id: string | null): void }).__setApplicationId(
    id,
  );

afterEach(() => setId('dev.patchhq.app'));

describe('app variant', () => {
  it('is Patch on dev.patchhq.app', () => {
    expect(isVoiceApp()).toBe(false);
    expect(appName()).toBe('Patch');
    expect(clientType()).toBe('surface-mobile');
    expect(deviceIdFor('abc')).toBe('abc');
    expect(homeRoute()).toBe('/(tabs)/chats');
    expect(unpairedRoute()).toBe('/pair');
    expect(apkSidecar().sidecar).toBe('android-latest.json');
    expect(apkStem()).toBe('patch');
    expect(onCallScreen('/chats/c1', 'c1')).toBe(true);
  });

  it('is Patch Voice on dev.patchhq.voice', () => {
    setId('dev.patchhq.voice');
    expect(isVoiceApp()).toBe(true);
    expect(appName()).toBe('Patch Voice');
    expect(clientType()).toBe('surface-voice-app');
    expect(deviceIdFor('abc')).toBe('voice:abc');
    expect(homeRoute()).toBe('/voice');
    expect(unpairedRoute()).toBe('/voice/first-run');
    expect(apkSidecar()).toEqual({
      sidecar: 'android-voice-latest.json',
      alias: 'patch-voice.apk',
    });
    expect(apkStem()).toBe('patch-voice');
    expect(onCallScreen('/voice/call', 'c1')).toBe(true);
    expect(onCallScreen('/voice', 'c1')).toBe(false);
  });
});

describe('voice routing', () => {
  it('shows only voice screens and the shared scanner', () => {
    for (const ok of ['/', '/pair', '/voice', '/voice/call', '/voice/settings', '/voice/first-run'])
      expect(isVoiceRoute(ok)).toBe(true);
    for (const no of ['/chats/c1', '/(tabs)/chats', '/settings/voice', '/new-chat', '/share'])
      expect(isVoiceRoute(no)).toBe(false);
  });

  it('sends anything else to Chats, or to first run when unpaired', () => {
    setId('dev.patchhq.voice');
    expect(voiceRouteRedirect('/chats/c1', true)).toBe('/voice');
    expect(voiceRouteRedirect('/chats/c1', false)).toBe('/voice/first-run');
    expect(voiceRouteRedirect('/voice', true)).toBeNull();
  });

  it('follows only the chat being called', () => {
    expect([...voiceFollowIds('c1')]).toEqual(['c1']);
    expect(voiceFollowIds(null).size).toBe(0);
  });
});
