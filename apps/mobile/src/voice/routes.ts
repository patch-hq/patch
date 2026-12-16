// The only routes Patch Voice shows (spec/07 § Voice-only app). The root layout
// sends anything else — a notification, a stale link, a route of the phone app
// that the shared bundle still contains — back to Chats (or to first run when the
// app is not paired).

import { homeRoute, unpairedRoute } from '../lib/appVariant';

/** The pairing scanner is shared with the phone app and serves Patch Voice's Scan a code. */
const SHARED = new Set(['/', '/pair']);

/** Whether `pathname` is a screen Patch Voice has. */
export function isVoiceRoute(pathname: string): boolean {
  return SHARED.has(pathname) || pathname === '/voice' || pathname.startsWith('/voice/');
}

/** Where to send the app from `pathname`, or null when it is already on a voice screen. */
export function voiceRouteRedirect(pathname: string, paired: boolean): string | null {
  if (isVoiceRoute(pathname)) return null;
  return paired ? homeRoute() : unpairedRoute();
}
