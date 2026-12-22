// What the Inbox remembers (spec/15 § Inbox and reports): one at a time or all,
// kept on this phone; and, until the app is closed, the chats dealt with and
// the ones that have had a card (see `inboxQueue`).

import { store } from './credential';

export type InboxMode = 'one' | 'all';

const MODE_KEY = 'patch.inbox.mode';

export const loadInboxMode = (): InboxMode =>
  store().getString(MODE_KEY) === 'all' ? 'all' : 'one';

export const saveInboxMode = (mode: InboxMode): void => store().set(MODE_KEY, mode);

/** Chat id to the `lastSeq` it had when dealt with. */
export const inboxSession = { handled: {} as Record<string, number>, shown: new Set<string>() };

/** Test seam: as a fresh launch would be. */
export function resetInboxSession(): void {
  inboxSession.handled = {};
  inboxSession.shown.clear();
}
