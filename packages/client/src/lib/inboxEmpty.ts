// What the Inbox says with no cards (spec/14 § Inbox): "nothing" is only claimed for hosts that can be heard from.

import { hostAwayPhrase, lastSeenPhrase } from '@patch/wire';
import { useChatStore } from '../chat/store.js';
import { useLoadView, waitWords } from '../copy/loadView.js';
import { hostNameOf, usePresenceStore, type HostPresence } from '../stores/presenceStore.js';
import { useReportsStore } from '../stores/reportsStore.js';
import { relativeTime } from './relativeTime.js';
import { useNow } from './useNow.js';

/** One line for the hosts that answer (absent when none does), then one for each that is away. */
export function inboxEmptyLines(
  hosts: Readonly<Record<string, HostPresence>>,
  now: number,
): string[] {
  const all = Object.values(hosts);
  const away = all.filter((h) => !h.online).map((h) => awayLine(h, now));
  if (away.length === 0) return ['Nothing waiting.'];
  return [
    ...(away.length < all.length ? ['Nothing waiting on hosts that are online.'] : []),
    ...away.sort((a, b) => a.localeCompare(b)),
  ];
}

function awayLine(h: HostPresence, now: number): string {
  const text = hostAwayPhrase(hostNameOf(h) ?? 'A host', 'offline');
  const seen = h.offlineAt ?? h.lastSeenAt;
  return seen === null ? `${text}.` : `${text}. ${lastSeenPhrase(relativeTime(seen, { now }))}.`;
}

/** The lines above, once the server has sent the hosts, chats and reports an empty list is read from; until then, the wait. */
export function useInboxEmptyLines(): string[] {
  const hosts = usePresenceStore((s) => s.hosts);
  const hostsSeeded = usePresenceStore((s) => s.hostsSeeded);
  const chatsLoaded = useChatStore((s) => s.hydrated);
  const reportsLoaded = useReportsStore((s) => s.loaded);
  const loaded = hostsSeeded && chatsLoaded && reportsLoaded;
  const view = useLoadView({ hasValue: loaded, pending: !loaded, error: null });
  const now = useNow(loaded, 60_000);
  return view === 'shown' ? inboxEmptyLines(hosts, now) : [waitWords(view)];
}
