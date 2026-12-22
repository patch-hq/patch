// What the Inbox remembers on this device (spec/14 § Inbox): the chats already
// handled, and whether it shows one item at a time or all of them.

import type { ChatRow } from '@patch/client';

const HANDLED_KEY = 'patch.inbox.handled';
const MODE_KEY = 'patch.inbox.mode';

export type InboxMode = 'one' | 'all';

export const loadMode = (): InboxMode => (localStorage.getItem(MODE_KEY) === 'all' ? 'all' : 'one');

export const saveMode = (mode: InboxMode): void => localStorage.setItem(MODE_KEY, mode);

/** The chats replied to or cleared from the Inbox on this device, by the `lastSeq` they had then. */
export function loadHandled(): Record<string, number> {
  const raw = localStorage.getItem(HANDLED_KEY);
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') throw new Error('not an object');
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'number') out[k] = v;
    return out;
  } catch (e) {
    // A corrupt record only brings cleared cards back; say so and start over.
    console.error('inbox: discarding unreadable handled list', e);
    localStorage.removeItem(HANDLED_KEY);
    return {};
  }
}

/** Record one chat as handled at `seq`, dropping entries for chats that no longer exist. */
export function saveHandled(handled: Record<string, number>, live: Record<string, ChatRow>): void {
  const kept: Record<string, number> = {};
  for (const [k, v] of Object.entries(handled)) if (live[k]) kept[k] = v;
  localStorage.setItem(HANDLED_KEY, JSON.stringify(kept));
}
