// Guaranteed delivery of permission and question answers (spec/12). The card resolves the instant the user taps, so
// an answer sent down a link that is dead but still reads OPEN would be lost with nothing on screen to say so, and
// the host's own expiry would deny the request. Every answer is held until the host's `chat.permission_response`
// echo for the same requestId (sent for a real expiry too), sent again on the retransmit tick and when the link or
// host returns, and kept in storage so a reload or a server deploy underneath the page does not lose it. The host
// dedups, and an answer to a request that no longer exists is a logged no-op there.

import { errorCopy, type WireEvent } from '@patch/wire';
import { deliveryPlatform, platform, whenConfigured } from '../platform.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { Retransmitter } from './retransmit.js';

/** How long an unanswered answer may wait before the user is told it is not getting through. */
export const PERMISSION_WARN_AFTER_MS = 20_000;
/** How long a stored answer is still worth sending: past this its turn is long gone. */
const MAX_AGE_MS = 60 * 60 * 1000;
export const PERMISSION_STORAGE_KEY = 'patch.permission-responses.v1';
export const DELIVERED_MESSAGE = 'Answer delivered';

export type PermissionResponse = Extract<WireEvent, { type: 'chat.permission_response' }>;

interface Held {
  event: PermissionResponse;
  firstSentAt: number;
  warned: boolean;
}

const held = new Retransmitter<Held>({
  send: (h) => deliveryPlatform().send(h.event),
  ready: () => {
    const { connection, hostOnline } = usePresenceStore.getState();
    return connection === 'connected' && hostOnline;
  },
  tick: (_id, h) => warn(h),
});

function warn(h: Held): void {
  if (h.warned || Date.now() - h.firstSentAt < PERMISSION_WARN_AFTER_MS) return;
  h.warned = true;
  platform().toast.error(errorCopy.title('notDelivered'), {
    retry: () => held.redeliver((x) => x === h),
  });
}

function persist(): void {
  const out: Record<string, { event: PermissionResponse; firstSentAt: number }> = {};
  for (const [requestId, h] of held.items())
    out[requestId] = { event: h.event, firstSentAt: h.firstSentAt };
  try {
    platform().storage.set(PERMISSION_STORAGE_KEY, JSON.stringify(out));
  } catch (err) {
    console.error('permission answers not stored:', err);
  }
}

export const permissionResponses = {
  /** Send an answer now and hold it until the host echoes it. */
  send(event: PermissionResponse): void {
    held.hold(event.requestId, { event, firstSentAt: Date.now(), warned: false });
    persist();
  },

  /** The host echoed the request: delivered, whatever the outcome. */
  ack(requestId: string): void {
    const h = held.ack(requestId);
    if (!h) return;
    persist();
    if (h.warned) platform().toast.ok(DELIVERED_MESSAGE);
  },

  /** The link or a host is back: send what is held, or only the answers `only` accepts. */
  redeliver: (only?: (event: PermissionResponse) => boolean): void =>
    held.redeliver(only && ((h) => only(h.event))),

  /** Hold what a previous run left unanswered; the tick sends it once the link and a host are up. */
  restore(): void {
    const raw = platform().storage.getString(PERMISSION_STORAGE_KEY);
    if (!raw) return;
    let stored: Record<string, { event: PermissionResponse; firstSentAt: number }>;
    try {
      stored = JSON.parse(raw);
    } catch (err) {
      console.error('stored permission answers are unreadable and were dropped:', err);
      return;
    }
    const now = Date.now();
    for (const [requestId, v] of Object.entries(stored)) {
      if (now - v.firstSentAt <= MAX_AGE_MS)
        held.restore(requestId, { event: v.event, firstSentAt: v.firstSentAt, warned: false });
    }
    persist();
  },

  /** Drop the timers and what is held in memory; what is stored stays, to outlive this run. */
  reset: (): void => held.reset(),
  size: (): number => held.size(),
};

whenConfigured(() => permissionResponses.restore());
