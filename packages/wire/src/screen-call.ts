// A call on a screen inside the Patch app (spec/16 § Screens, spec/07 § A call
// keeps going in the background). A tablet used as a screen runs the display
// page in the app's WebView, and the page holds its own calls. The page tells
// the app about its call, so the app puts up the same call notification any
// call has (status, timer, End) and holds the microphone's foreground service
// for it; the notification's buttons come back to the page.

import { z } from 'zod';

/** Page → app: the call the page holds now, or null when it holds none. */
export const ScreenCallReport = z.object({
  type: z.literal('patch.screen.call'),
  /** The key the app gave the page (`screenCallKeyScript`); a page given none sends none. */
  key: z.string().optional(),
  call: z
    .object({
      chatId: z.string().min(1),
      /** The chat's title: the caller the notification names. */
      title: z.string(),
      /** When the call began, epoch ms. */
      startedAt: z.number(),
      mode: z.enum(['call', 'hands-free']),
      muted: z.boolean(),
      paused: z.boolean(),
      /** The cost so far as the notification prints it; null until the host has said. */
      cost: z.string().nullable(),
      /** What the line is doing when it is not simply live (`lineStatusText`); null when it is. */
      line: z.string().nullable(),
      /** The session to end if the page goes away holding it; null before it has one. */
      sessionId: z.string().nullable(),
    })
    .nullable(),
});
export type ScreenCallReport = z.infer<typeof ScreenCallReport>;
export type ScreenCall = NonNullable<ScreenCallReport['call']>;

/** The colours a page may name: what `getComputedStyle` gives for an opaque one. */
export const PAGE_COLOR = /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/;

/** Page → app: the colour at the foot of the artifact it shows, for the strip behind the system's
 *  navigation bar; null for the display's own. Sent only to an app that asked for it. */
export const ScreenFootReport = z.object({
  type: z.literal('patch.screen.foot'),
  key: z.string(),
  color: z.string().regex(PAGE_COLOR).nullable(),
});
export type ScreenFootReport = z.infer<typeof ScreenFootReport>;

/** The global an app that takes `ScreenFootReport` sets beside the key. */
export const SCREEN_FOOT_GLOBAL = 'patchScreenFoot';

/** Day and night on a display (spec/16 § Screens): dark from 19:00 to 07:00 by its own clock. */
export function displaySchemeAt(now: Date): 'light' | 'dark' {
  const h = now.getHours();
  return h >= 19 || h < 7 ? 'dark' : 'light';
}

/**
 * The global the app sets, in the page's own frame only, to the key its reports
 * must carry. The app's message channel is open to every frame in the WebView,
 * the pages an agent wrote included; the key is what only the display page has.
 */
export const SCREEN_CALL_KEY_GLOBAL = 'patchScreenCallKey';

/** The script the app runs in the main frame, before the page's own: it hands the key to the page at `page` and no other. */
export function screenCallKeyScript(key: string, page: string): string {
  return `if (location.origin + location.pathname === ${JSON.stringify(page)}) { window.${SCREEN_CALL_KEY_GLOBAL} = ${JSON.stringify(key)}; window.${SCREEN_FOOT_GLOBAL} = true; } true;`;
}

/** App → page: a press on the call notification's buttons. */
export const SCREEN_CALL_ACTIONS = ['stop', 'mute', 'mode', 'resume', 'pause'] as const;
export type ScreenCallAction = (typeof SCREEN_CALL_ACTIONS)[number];

/** The global the page exposes for the app's `injectJavaScript`. */
export const SCREEN_CALL_GLOBAL = 'patchScreenCall';

/** The script the app injects to hand the page a button press. */
export function screenCallActionScript(action: ScreenCallAction): string {
  return `window.${SCREEN_CALL_GLOBAL} && window.${SCREEN_CALL_GLOBAL}(${JSON.stringify(action)}); true;`;
}
