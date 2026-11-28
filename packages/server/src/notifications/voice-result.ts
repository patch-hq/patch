// An answer a voice call was owed lands after the call ended (spec/07 § Answers
// after hang-up). It is never left only in the chat: it reaches the user by the
// rules every other interrupt follows (spec/09 § Reaching the user).
//
//   - The call was on a voice device: said on that device (the `speakers`
//     channel, which pushes it when the device cannot be reached).
//   - Otherwise `auto-notify` speaks it on the surface the user is at, the way
//     a `patch_call` is spoken, and `notify` raises a notification that opens
//     the chat.

import type { NotifyEvent, PatchCallEvent, VoiceResultEvent } from '@patch/wire';

export interface VoiceResultDeps {
  /** Raise a notification: the bell, then the router. */
  notify: (event: NotifyEvent) => void;
  /** Speak a line aloud on the surface the user is at (a speak-only call). */
  speak: (call: PatchCallEvent) => void;
  /** The account's reach setting. */
  reach: () => 'notify' | 'auto-notify';
}

export function deliverVoiceResult(event: VoiceResultEvent, deps: VoiceResultDeps): void {
  const { chatId, message, deviceId } = event;
  if (deviceId !== undefined) {
    deps.notify({ type: 'notify', chatId, channel: 'speakers', deviceId, message });
    return;
  }
  if (deps.reach() === 'auto-notify') {
    deps.speak({ type: 'patch.call', chatId, message, speakOnly: true });
    return;
  }
  deps.notify({ type: 'notify', chatId, message, priority: 'normal' });
}
