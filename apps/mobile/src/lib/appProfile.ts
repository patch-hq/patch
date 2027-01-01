// Which app this bundle is running as, told to it by the app.
//
// The call engine, connection, stores, pairing and updates in this folder serve more than
// one app: the phone app (this package's own `app/` screens) and apps built on it in their
// own repositories, such as Patch Voice (spec/07 § Voice-only app). What differs between
// them is small and is one `AppProfile`. An app hands its profile over once, before anything
// else runs (`setAppProfile` from its entry file); the phone app passes nothing and gets
// `PHONE_PROFILE`. Nothing here knows another app's screens.

import type { Connection } from '@patch/client';
import type { Href } from 'expo-router';
import {
  RELEASE_MANIFEST,
  RELEASE_SIGNATURE,
  VOICE_RELEASE_APP,
  VOICE_RELEASE_MANIFEST,
  VOICE_RELEASE_SIGNATURE,
} from '@patch/auth/release';
import { RELEASE_REPO, VOICE_RELEASE_REPO } from '@patch/wire';

/** One of the apps, as a release publishes it (`11-deployment.md` § Mobile updates). */
export interface PublishedApp {
  /** Its application id, the only package its APK may install as. */
  id: string;
  name: string;
  /** The file describing its latest APK. */
  sidecar: string;
  /** The stem of the APK's file name: `<stem>-<version>.apk`. */
  stem: string;
  /** The repository whose releases hold its APK, for a phone that cannot reach the server. */
  repo: string;
  /** The signed manifest of its releases and that manifest's signature, as the server publishes them. */
  manifest: string;
  signature: string;
  /** What that manifest must say `app` is: none for Patch's own release, so neither is taken for the other. */
  releaseApp?: string;
}

/** What the server records for a device and what the device declares when pairing. */
export type SurfaceClientType = 'surface-mobile' | 'surface-voice-app';

export interface AppProfile {
  app: PublishedApp;
  /** The `clientType` the app declares at pairing and in its hello. */
  clientType: SurfaceClientType;
  /** Keeps this app's device id apart from the phone app's on one phone. */
  deviceIdPrefix: string;
  /** Where the app starts once it is paired. */
  homeRoute: Href;
  /** Where the app goes when it is not paired, or is signed out. */
  unpairedRoute: Href;
  /** Where Settings goes back to. */
  settingsHomeRoute: Href;
  /** Where a call's chat is shown. */
  callChatHref(chatId: string): Href;
  /** Whether `pathname` is the screen of the call on `chatId` (the call strip then has no link to it). */
  onCallScreen(pathname: string, chatId: string): boolean;
  /** Whether the pairing scanner opens straight to the camera (the app has its own welcome screen). */
  scannerFirst: boolean;
  /** What the app calls itself on the phone's own row in Settings → Updates; the phone app says only "App". */
  apkLabel: string;
  /** Whether a data-only push rings an agent's call or a timer natively. */
  ringsNatively: boolean;
  /** Whether the connection reads the account's history feed. */
  readsHistory: boolean;
  /** Registers what the app follows on the connection, in place of the phone app's full set; the phone app has none. */
  follow?: (conn: Connection) => void;
  /** What the app sets up once it is linked, in place of the phone app's full start-up; the phone app has none. */
  bootstrapLinked?: () => Promise<void>;
}

export const PHONE_APP: PublishedApp = {
  id: 'dev.patchhq.app',
  name: 'Patch',
  sidecar: 'android-latest.json',
  stem: 'patch',
  repo: RELEASE_REPO,
  manifest: RELEASE_MANIFEST,
  signature: RELEASE_SIGNATURE,
};

/**
 * Patch Voice, as the phone app knows it: the package it installs and hands a pairing code to,
 * and the files it is published as. It knows nothing else of that app.
 */
export const PATCH_VOICE: PublishedApp = {
  id: 'dev.patchhq.voice',
  name: 'Patch Voice',
  sidecar: 'voice-latest.json',
  // Not `patch-voice`: the copy Patch's own release carries for older installs has that name.
  stem: 'patch-voice-app',
  repo: VOICE_RELEASE_REPO,
  manifest: VOICE_RELEASE_MANIFEST,
  signature: VOICE_RELEASE_SIGNATURE,
  releaseApp: VOICE_RELEASE_APP,
};

/** The phone app's profile: what the bundle is when its entry file sets none. */
export const PHONE_PROFILE: AppProfile = {
  app: PHONE_APP,
  clientType: 'surface-mobile',
  deviceIdPrefix: '',
  homeRoute: '/(tabs)/chats',
  unpairedRoute: '/pair',
  settingsHomeRoute: '/(tabs)/settings',
  callChatHref: (chatId) => `/chats/${chatId}` as Href,
  onCallScreen: (pathname, chatId) => pathname === `/chats/${encodeURIComponent(chatId)}`,
  scannerFirst: false,
  apkLabel: 'App',
  ringsNatively: true,
  readsHistory: true,
};

let registered: AppProfile | null = null;
let read = false;

/** Tell the bundle which app it is. Once, before anything reads it. */
export function setAppProfile(profile: AppProfile): void {
  if (read && registered !== profile) {
    throw new Error(
      'setAppProfile: the app profile was already read; set it first in the entry file',
    );
  }
  registered = profile;
}

/** The profile of the app this bundle is running as. */
export function appProfile(): AppProfile {
  read = true;
  return registered ?? PHONE_PROFILE;
}

/** The app this bundle is running in. */
export function thisApp(): PublishedApp {
  return appProfile().app;
}

/** What the app is called to the person using it. */
export function appName(): string {
  return thisApp().name;
}

/** The `clientType` this app declares at pairing and in its hello. */
export function clientType(): SurfaceClientType {
  return appProfile().clientType;
}

/** The device id this app reports for the phone whose Android id is `androidId`. */
export function deviceIdFor(androidId: string): string {
  return `${appProfile().deviceIdPrefix}${androidId}`;
}

export function homeRoute(): Href {
  return appProfile().homeRoute;
}

export function unpairedRoute(): Href {
  return appProfile().unpairedRoute;
}

export function callChatHref(chatId: string): Href {
  return appProfile().callChatHref(chatId);
}

export function onCallScreen(pathname: string, chatId: string): boolean {
  return appProfile().onCallScreen(pathname, chatId);
}
