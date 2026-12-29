// Which app this bundle is running in (spec/07 § Voice-only app).
//
// Patch and Patch Voice are one JavaScript bundle on one native project built as
// two product flavours (plugins/withVoiceFlavor.js). The only thing that tells
// them apart at runtime is the application id the installer gave the running
// package, so it is read here, once, and nothing else in the app inspects it.
// Everything that differs — which screens exist, what is registered, what the app
// is called to the user, what it declares when it pairs — asks this module.

import * as Application from 'expo-application';
import type { Href } from 'expo-router';

/** The application id of Patch Voice (the `voice` flavour). */
export const VOICE_APP_ID = 'dev.patchhq.voice';

/** The surface kind the server records for Patch Voice, and what it declares when pairing. */
export const VOICE_APP_CLIENT_TYPE = 'surface-voice-app';
export const MOBILE_CLIENT_TYPE = 'surface-mobile';

/** The prefix that keeps Patch Voice's device id apart from the phone app's on one phone. */
export const VOICE_DEVICE_ID_PREFIX = 'voice:';

/** Whether this is Patch Voice. */
export function isVoiceApp(): boolean {
  return Application.applicationId === VOICE_APP_ID;
}

/** One of the two apps, as a release publishes it (`11-deployment.md` § Mobile updates). */
export interface PublishedApp {
  /** Its application id, the only package its APK may install as. */
  id: string;
  name: string;
  /** The file describing its latest APK. */
  sidecar: string;
  /** The stem of the APK's file name: `<stem>-<version>.apk`. */
  stem: string;
}

const PATCH: PublishedApp = {
  id: 'dev.patchhq.app',
  name: 'Patch',
  sidecar: 'android-latest.json',
  stem: 'patch',
};
export const PATCH_VOICE: PublishedApp = {
  id: VOICE_APP_ID,
  name: 'Patch Voice',
  sidecar: 'android-voice-latest.json',
  stem: 'patch-voice',
};

/** The app this bundle is running in. */
export function thisApp(): PublishedApp {
  return isVoiceApp() ? PATCH_VOICE : PATCH;
}

/** What the app is called to the person using it. */
export function appName(): string {
  return thisApp().name;
}

/** The `clientType` this app declares at pairing and in its hello. */
export function clientType(): typeof VOICE_APP_CLIENT_TYPE | typeof MOBILE_CLIENT_TYPE {
  return isVoiceApp() ? VOICE_APP_CLIENT_TYPE : MOBILE_CLIENT_TYPE;
}

/** The device id this app reports for the phone whose Android id is `androidId`. */
export function deviceIdFor(androidId: string): string {
  return isVoiceApp() ? `${VOICE_DEVICE_ID_PREFIX}${androidId}` : androidId;
}

/** Where the app starts once it is paired. */
export function homeRoute(): '/voice' | '/(tabs)/chats' {
  return isVoiceApp() ? '/voice' : '/(tabs)/chats';
}

/** Where the app goes when it is not paired, or is signed out. */
export function unpairedRoute(): '/voice/first-run' | '/pair' {
  return isVoiceApp() ? '/voice/first-run' : '/pair';
}

/** Where a call's chat is shown: its chat screen, or in Patch Voice the call screen. */
export function callChatHref(chatId: string): Href {
  return (
    isVoiceApp() ? `/voice/call?chatId=${encodeURIComponent(chatId)}` : `/chats/${chatId}`
  ) as Href;
}

/** Whether `pathname` is the screen of the call on `chatId` (the call strip then has no link to it). */
export function onCallScreen(pathname: string, chatId: string): boolean {
  return isVoiceApp()
    ? pathname === '/voice/call'
    : pathname === `/chats/${encodeURIComponent(chatId)}`;
}
