// Voice-device control-plane WSS frames (spec/16-voice-device.md § Control
// WSS). The persistent control WSS terminates at the server
// (`wss://<server>/device/control`, packages/server/src/device-control.ts);
// the per-session audio WSS uses the separate `@patch/wire/audio` frames.
//
// Device firmware (e.g. patch-hq/patch-voice-pe) implements the other side.
// Any drift fails loudly (zod `.strict()`), never silently coerces
// (spec/principles.md "No fallbacks").
//
// Kept in a subpath (`@patch/wire/device-control`) like `./audio` so the
// surface-facing wire union stays lean — only the server's control-WSS
// handler imports this.

import { z } from 'zod';
import { GlanceCard, ScreenPage } from './events.js';

/**
 * The address that turns a browser or WebView into a screen: Patch's display
 * page, with the screen's token in the fragment (which is never sent to a
 * server). `origin` is the server's address.
 */
export function screenAddress(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/app/screen.html#token=${encodeURIComponent(token)}`;
}

// --- device → host -------------------------------------------------------

/** First frame after the control WSS upgrade. */
export const DeviceHelloFrame = z
  .object({
    type: z.literal('hello'),
    deviceId: z.string().min(1),
    fwVersion: z.string().min(1),
    muted: z.boolean(),
  })
  .strict();
export type DeviceHelloFrame = z.infer<typeof DeviceHelloFrame>;

/** Wake-word fired on-device → host prepares an audio session. */
export const DeviceWakeDetectedFrame = z.object({ type: z.literal('wake_detected') }).strict();
export type DeviceWakeDetectedFrame = z.infer<typeof DeviceWakeDetectedFrame>;

/** Session-end reasons, verbatim from spec/16 §Wire protocol. */
export const DeviceSessionEndReason = z.enum(['vad-timeout', 'user-button', 'agent-finished']);
export type DeviceSessionEndReason = z.infer<typeof DeviceSessionEndReason>;

export const DeviceSessionEndFrame = z
  .object({
    type: z.literal('session_end'),
    reason: DeviceSessionEndReason,
  })
  .strict();
export type DeviceSessionEndFrame = z.infer<typeof DeviceSessionEndFrame>;

/** Reply to a `ring` frame — user accepted. */
export const DeviceRingAcceptedFrame = z.object({ type: z.literal('ring_accepted') }).strict();
export type DeviceRingAcceptedFrame = z.infer<typeof DeviceRingAcceptedFrame>;

/** Reply to a `ring` frame — user dismissed (or 30s timeout on-device). */
export const DeviceRingDismissedFrame = z.object({ type: z.literal('ring_dismissed') }).strict();
export type DeviceRingDismissedFrame = z.infer<typeof DeviceRingDismissedFrame>;

/** Hardware mute switch flipped. */
export const DeviceMuteChangedFrame = z
  .object({
    type: z.literal('mute_changed'),
    muted: z.boolean(),
  })
  .strict();
export type DeviceMuteChangedFrame = z.infer<typeof DeviceMuteChangedFrame>;

/** The user stopped a ringing timer or alarm on the device (button, or "stop"). */
export const DeviceTimerStoppedFrame = z
  .object({ type: z.literal('timer_stopped'), timerId: z.string().min(1) })
  .strict();
export type DeviceTimerStoppedFrame = z.infer<typeof DeviceTimerStoppedFrame>;

/** A screen's user closed a page (the tab's ×): the server removes it. */
export const DeviceScreenDismissedFrame = z
  .object({ type: z.literal('screen_dismissed'), pageId: z.string().min(1) })
  .strict();
export type DeviceScreenDismissedFrame = z.infer<typeof DeviceScreenDismissedFrame>;

/** A screen's user tapped a glance card: the server drops it everywhere. */
export const DeviceCardDismissedFrame = z
  .object({ type: z.literal('card_dismissed'), cardId: z.string().min(1) })
  .strict();
export type DeviceCardDismissedFrame = z.infer<typeof DeviceCardDismissedFrame>;

export const DeviceControlInbound = z.discriminatedUnion('type', [
  DeviceCardDismissedFrame,
  DeviceScreenDismissedFrame,
  DeviceTimerStoppedFrame,
  DeviceHelloFrame,
  DeviceWakeDetectedFrame,
  DeviceSessionEndFrame,
  DeviceRingAcceptedFrame,
  DeviceRingDismissedFrame,
  DeviceMuteChangedFrame,
]);
export type DeviceControlInbound = z.infer<typeof DeviceControlInbound>;

// --- host → device -------------------------------------------------------

/**
 * Host tells the device to open an audio WSS. Carries the daemon-minted
 * per-session HMAC voice token (spec/16 §Wire protocol "Voice-token
 * delivery"): the device never calls the server's mint endpoint itself.
 * `chatId` is included so a conversational session knows its target chat.
 * `accountId` is included so the device can declare the identity the audio WSS
 * expects on `audio.session_start` WITHOUT decoding the (opaque) voice token:
 * the host mints the token bound to {accountId, surfaceId=deviceId, chatId}
 * and the audio server rejects a session whose declared accountId/chatId don't
 * match the token's claims. The device only ever talks to its paired host,
 * so the host hands it the accountId rather than the device knowing it.
 */
export const DeviceSessionStartFrame = z
  .object({
    type: z.literal('session_start'),
    sessionId: z.string().min(1),
    voiceToken: z.string().min(1),
    accountId: z.string().min(1),
    chatId: z.string().min(1),
    /** True for a ring-initiated call; false for a one-way speakers notify. */
    conversational: z.boolean(),
    /** How long the device stays open for a follow-up after a reply, in ms. Patch decides it. */
    followupMs: z.number().int().nonnegative().optional(),
  })
  .strict();
export type DeviceSessionStartFrame = z.infer<typeof DeviceSessionStartFrame>;

/** Host wants this device to ring (notification or call). */
export const DeviceRingFrame = z
  .object({
    type: z.literal('ring'),
    chatId: z.string().min(1),
    message: z.string().optional(),
    conversational: z.boolean(),
    /** Step-3 low-volume general announcement (spec/16 §Outbound routing). */
    lowVolume: z.boolean().optional(),
  })
  .strict();
export type DeviceRingFrame = z.infer<typeof DeviceRingFrame>;

export const DeviceLedState = z.enum(['idle', 'listening', 'agent-speaking', 'ringing']);
export type DeviceLedState = z.infer<typeof DeviceLedState>;

/** Optional UI hint — the device may also derive LED state locally. */
export const DeviceLedFrame = z
  .object({
    type: z.literal('led'),
    state: DeviceLedState,
  })
  .strict();
export type DeviceLedFrame = z.infer<typeof DeviceLedFrame>;

/** Host-side error surfaced to the device (e.g. concurrency cap). */
export const DeviceErrorFrame = z
  .object({
    type: z.literal('error'),
    message: z.string(),
  })
  .strict();
export type DeviceErrorFrame = z.infer<typeof DeviceErrorFrame>;

/**
 * Every live timer, sent on connect and after each change. The device draws
 * the ring from it: `running` counts down to `endsAt` (the device converts to
 * its own clock with `serverNow`), `paused` holds `leftMs`, `ringing` plays the alarm until stopped.
 * `ringing` timers whose `deviceId` is another device ring here too.
 */
export const DeviceTimersFrame = z
  .object({
    type: z.literal('timers'),
    serverNow: z.number().int(),
    timers: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string(),
          kind: z.enum(['timer', 'alarm']),
          endsAt: z.number().int(),
          totalMs: z.number().int().positive(),
          state: z.enum(['running', 'paused', 'ringing']),
          /** Ms left while `paused`: it does not count down. */
          leftMs: z.number().int().positive().optional(),
          /** True when this device set it: it counts down on the ring only here. */
          own: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export type DeviceTimersFrame = z.infer<typeof DeviceTimersFrame>;

/**
 * What a screen shows, sent to a `screen` device on connect and after each
 * change: its pages in the order they were shown, and the one that was shown
 * last (`focus`), which the screen brings to the front when it changes. A
 * screen with no pages shows the idle clock.
 */
export const DeviceScreenFrame = z
  .object({
    type: z.literal('screen'),
    pages: z.array(ScreenPage),
    focus: z.string().min(1).nullable(),
    /** The glance cards for this screen (those for every screen, and those for it). */
    cards: z.array(GlanceCard),
  })
  .strict();
export type DeviceScreenFrame = z.infer<typeof DeviceScreenFrame>;

export const DeviceControlOutbound = z.discriminatedUnion('type', [
  DeviceScreenFrame,
  DeviceTimersFrame,
  DeviceSessionStartFrame,
  DeviceRingFrame,
  DeviceLedFrame,
  DeviceErrorFrame,
]);
export type DeviceControlOutbound = z.infer<typeof DeviceControlOutbound>;

// --- codec -----------------------------------------------------------------

export function encodeDeviceControl(frame: DeviceControlOutbound): string {
  return JSON.stringify(frame);
}

/** Parse a device → host control frame. Throws on any unknown/invalid shape. */
export function decodeDeviceControl(raw: string | Buffer | Uint8Array): DeviceControlInbound {
  let text: string;
  if (typeof raw === 'string') text = raw;
  else text = Buffer.from(raw).toString('utf8');
  const parsed: unknown = JSON.parse(text);
  return DeviceControlInbound.parse(parsed);
}
