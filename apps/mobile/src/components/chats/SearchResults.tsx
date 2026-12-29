// The Chats tab while a query long enough to send is typed (spec/15 ## Chats tab §
// Search, spec/03 § Chat search): the group chips and the order, then one
// virtualised list of hits. The previous hits stay, dimmed, while a changed query reloads.

import React from 'react';
import { FlatList, Text, View } from 'react-native';
import { MessageCircle } from 'lucide-react-native';
import { searchNote, useLinkDown, useRetryView } from '@patch/client';
import {
  SEARCH_SORTS,
  type ChatSearchFilter,
  type ChatSearchHit,
  type SortOrder,
} from '@patch/wire';
import { CHATS_SEARCHING, CHATS_SEARCH_INDEXING } from '../../lib/labels';
import { EMPTY_STATES } from '../../lib/emptyStates';
import { listBottomInset, space, typography, useTheme } from '../../lib/theme';
import { useChatSearch } from '../../lib/useChatSearch';
import { EmptyState } from '../EmptyState';
import { NotLoaded } from '../NotLoaded';
import { SortSheet } from '../lifecycle/SortSheet';
import { SearchChips } from './SearchChips';
import { SearchHitRow } from './SearchHitRow';

const keyOf = (hit: ChatSearchHit): string => hit.chatId;
const renderHit = ({ item }: { item: ChatSearchHit }): React.ReactElement => (
  <SearchHitRow hit={item} />
);

export function SearchResults({
  query,
  exclude,
  onToggle,
  sort,
  onSort,
}: {
  query: string;
  exclude: readonly ChatSearchFilter[];
  onToggle: (filter: ChatSearchFilter) => void;
  sort: SortOrder;
  onSort: (sort: SortOrder) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { response, pending, error, retry: ask } = useChatSearch(query, exclude, sort);
  const [sorting, setSorting] = React.useState(false);
  const { view, retry } = useRetryView({ hasValue: response !== null, pending, error }, ask);
  const held = searchNote(error, useLinkDown(), pending);
  const note = { ...typography.meta, paddingHorizontal: space.lg, paddingVertical: space.sm };
  return (
    <View style={{ flex: 1 }}>
      {response === null ? null : (
        <SearchChips
          counts={response.counts}
          exclude={exclude}
          onToggle={onToggle}
          sort={sort}
          onSort={() => setSorting(true)}
        />
      )}
      {response?.indexing != null ? (
        <Text testID="chat-search-indexing" style={{ ...note, color: colors.ink3 }}>
          {CHATS_SEARCH_INDEXING}
        </Text>
      ) : null}
      {held?.failed || (held === null && view === 'slow') ? (
        <View testID={held ? 'chat-search-error' : 'chat-search-slow'}>
          <NotLoaded view={view} error={held?.text ?? null} onRetry={retry} />
        </View>
      ) : held !== null && response === null ? (
        <Text testID="chat-search-waiting" style={{ ...note, color: colors.ink3 }}>
          {held.text}
        </Text>
      ) : response === null ? (
        <Text testID="chat-search-searching" style={{ ...note, color: colors.ink3 }}>
          {CHATS_SEARCHING}
        </Text>
      ) : (
        <FlatList
          testID="chat-search-results"
          data={response.hits}
          style={{ opacity: pending ? 0.5 : 1 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={listBottomInset}
          keyExtractor={keyOf}
          renderItem={renderHit}
          ListEmptyComponent={
            <EmptyState
              icon={MessageCircle}
              title={EMPTY_STATES.chatSearch.title}
              body={EMPTY_STATES.chatSearch.body}
            />
          }
        />
      )}
      {sorting ? (
        <SortSheet
          sorts={SEARCH_SORTS}
          sort={sort}
          onChange={onSort}
          onClose={() => setSorting(false)}
        />
      ) : null}
    </View>
  );
}
