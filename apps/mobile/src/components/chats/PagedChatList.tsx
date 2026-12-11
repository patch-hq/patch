// A lifecycle screen of chats the roster does not hold (spec/15 ## Lifecycle
// screens): Hidden, Archived, Deleted or Automations, paged from the server as the
// list is scrolled. Every row is an ordinary chat row, in one card.

import React from 'react';
import { FlatList } from 'react-native';
import { cardPos } from '../../lib/chatList';
import { LIFECYCLE_SCREENS, type LifecycleKind } from '../../lib/lifecycleScreens';
import { usePagedChats } from '../../lib/pagedChats';
import { ChatRowItem } from '../ChatRow';
import { EmptyState } from '../EmptyState';

export function PagedChatList({ kind }: { kind: LifecycleKind }): React.ReactElement | null {
  const { icon, empty, paged } = LIFECYCLE_SCREENS[kind];
  if (paged === undefined) throw new Error(`${kind} is not a paged screen`);
  const { ids, loaded, loadMore } = usePagedChats(paged);
  if (loaded && ids.length === 0) {
    return <EmptyState icon={icon} title={empty.title} body={empty.body} />;
  }
  return (
    <FlatList
      testID={`lifecycle-list-${kind}`}
      data={ids}
      keyExtractor={(id) => id}
      renderItem={({ item, index }) => (
        <ChatRowItem chatId={item} position={cardPos(index, ids.length)} />
      )}
      onEndReached={loadMore}
      onEndReachedThreshold={1}
    />
  );
}
