// The results list for a search query long enough to send (spec/15 ## Chats tab §
// Search, spec/03 § Chat search).

import React from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { MessageCircle } from 'lucide-react-native';
import type { ChatSearchHit, ChatSearchHostResult } from '@patch/wire';
import { CHATS_SEARCHING, CHATS_SEARCH_MORE, chatSearchFailed } from '../../lib/labels';
import {
  hostMarkerText,
  localSearchHits,
  searchHitRoute,
  useChatSearch,
  type ChatSearchState,
} from '../../lib/chatSearch';
import { EMPTY_STATES } from '../../lib/emptyStates';
import { space, typography, useTheme } from '../../lib/theme';
import { useRosterRows } from '../../stores/chatStore';
import { usePresenceStore } from '../../stores/presenceStore';
import { ChatRowItem } from '../ChatRow';
import { ChatSearchHitRow, SearchMatchLine } from '../ChatSearchHitRow';
import { EmptyState } from '../EmptyState';

/** One row of the search results list (spec/03 § Chat search). */
type SearchItem =
  | { kind: 'searching' }
  | { kind: 'hit'; hit: ChatSearchHit; local: boolean }
  | { kind: 'empty' }
  | { kind: 'error'; message: string }
  | { kind: 'more'; busy: boolean }
  | { kind: 'host'; host: ChatSearchHostResult; text: string };

/**
 * The results list for a query long enough to send. Until the server answers
 * the current query, the loaded chats filtered locally stand in under a
 * "Searching…" line; once it answers, its hits are the list — the server is
 * the truth. A failure is a row, never only a toast, and every host that was
 * not searched is named under the results, even when there are none.
 */
function buildSearchItems(
  s: ChatSearchState,
  local: ChatSearchHit[],
  hostName: (hostId: string, fromServer: string | null) => string,
): SearchItem[] {
  if (s.status === 'waiting') {
    return [
      { kind: 'searching' },
      ...local.map((hit): SearchItem => ({ kind: 'hit', hit, local: true })),
    ];
  }
  if (s.status === 'failed') return [{ kind: 'error', message: String(s.error) }];
  const out: SearchItem[] = [];
  if (s.hits.length === 0) out.push({ kind: 'empty' });
  for (const hit of s.hits) out.push({ kind: 'hit', hit, local: false });
  if (s.nextOffset !== null) out.push({ kind: 'more', busy: s.loadingMore });
  if (s.error !== null) out.push({ kind: 'error', message: s.error });
  for (const host of s.hosts) {
    const text = hostMarkerText(host, hostName(host.hostId, host.hostName));
    if (text !== null) out.push({ kind: 'host', host, text });
  }
  return out;
}

function searchItemKey(item: SearchItem): string {
  if (item.kind === 'hit') return `hit-${item.hit.chatId}`;
  if (item.kind === 'host') return `host-${item.host.hostId}`;
  return item.kind;
}

export function SearchResults({ query }: { query: string }): React.ReactElement {
  const colors = useTheme();
  const search = useChatSearch(query);
  const chats = useRosterRows();
  // A host is named as the app already names it (its self-reported hostName,
  // the Hosts section's label), then by what the server said, then its id.
  const presence = usePresenceStore((s) => s.hosts);
  const hostName = (hostId: string, fromServer: string | null): string =>
    presence[hostId]?.host?.hostName ?? presence[hostId]?.registeredName ?? fromServer ?? hostId;
  const serverNames = new Map(search.hosts.map((h) => [h.hostId, h.hostName]));
  const waiting = search.status === 'waiting';
  const local = React.useMemo(
    () => (waiting ? localSearchHits(Object.values(chats), query) : []),
    [waiting, chats, query],
  );
  const items = buildSearchItems(search, local, hostName);
  const quiet = { ...typography.meta, color: colors.ink3 } as const;
  const noteRow = { paddingHorizontal: space.lg, paddingVertical: space.sm } as const;
  return (
    <FlatList
      testID="chat-search-results"
      data={items}
      keyboardShouldPersistTaps="handled"
      keyExtractor={searchItemKey}
      renderItem={({ item }) => {
        switch (item.kind) {
          case 'searching':
            return (
              <Text testID="chat-search-searching" style={{ ...quiet, ...noteRow }}>
                {CHATS_SEARCHING}
              </Text>
            );
          case 'hit': {
            // A chat the app holds is the list's own row (same swipe tray and
            // actions) with the snippet under it; any other hit is a plain card.
            const row = chats[item.hit.chatId];
            if (row !== undefined) {
              return (
                <View testID={item.local ? 'chat-search-local-hit' : 'chat-search-hit'}>
                  <ChatRowItem
                    chatId={row.chatId}
                    to={searchHitRoute(item.hit)}
                    matchLine={<SearchMatchLine hit={item.hit} />}
                  />
                </View>
              );
            }
            return (
              <ChatSearchHitRow
                hit={item.hit}
                hostName={hostName(item.hit.hostId, serverNames.get(item.hit.hostId) ?? null)}
                testID={item.local ? 'chat-search-local-hit' : 'chat-search-hit'}
              />
            );
          }
          case 'empty':
            return (
              <EmptyState
                icon={MessageCircle}
                title={EMPTY_STATES.chatSearch.title}
                body={EMPTY_STATES.chatSearch.body}
              />
            );
          case 'error':
            return (
              <Text testID="chat-search-error" style={{ ...quiet, ...noteRow, color: colors.red }}>
                {chatSearchFailed(item.message)}
              </Text>
            );
          case 'more':
            return (
              <Pressable
                testID="chat-search-more"
                onPress={search.loadMore}
                disabled={item.busy}
                accessibilityRole="button"
                style={{ ...noteRow, alignItems: 'center', opacity: item.busy ? 0.5 : 1 }}
              >
                <Text style={{ ...typography.label, color: colors.leafSoft }}>
                  {item.busy ? CHATS_SEARCHING : CHATS_SEARCH_MORE}
                </Text>
              </Pressable>
            );
          case 'host':
            return (
              <Text
                testID={`chat-search-host-${item.host.hostId}`}
                style={{ ...quiet, ...noteRow }}
              >
                {item.text}
              </Text>
            );
        }
      }}
    />
  );
}
