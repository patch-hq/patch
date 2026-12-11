// The Snoozed screen (spec/15 ## Lifecycle screens): the roster's snoozed chats
// grouped by when they wake, each row showing its wake time.

import React from 'react';
import { FlatList } from 'react-native';
import { isSnoozeUntilComplete } from '@patch/wire';
import { cardPos, type CardPos } from '../../lib/chatList';
import { LIFECYCLE_SCREENS } from '../../lib/lifecycleScreens';
import { formatWakeTimeCompact } from '../../lib/snooze';
import { groupSnoozed } from '../../lib/snoozedGroups';
import { useChatStore } from '../../stores/chatStore';
import { roster, useRosterVersion } from '../../stores/rosterIndex';
import { ChatRowItem } from '../ChatRow';
import { EmptyState } from '../EmptyState';
import { ProjectHeader } from './ProjectCard';

type Item =
  | { kind: 'header'; label: string }
  | { kind: 'row'; chatId: string; pos: CardPos; trailing: string };

export function SnoozedList(): React.ReactElement {
  const structure = useRosterVersion();
  const items = React.useMemo(() => {
    const chats = useChatStore.getState().chats;
    return groupSnoozed(
      roster.snoozed().map((id) => chats[id]!),
      Date.now(),
    ).flatMap((g): Item[] => [
      { kind: 'header', label: g.label },
      ...g.rows.map(
        (row, i): Item => ({
          kind: 'row',
          chatId: row.chatId,
          pos: cardPos(i, g.rows.length),
          // The group already says "until done".
          trailing: isSnoozeUntilComplete(row.snoozedUntil)
            ? ''
            : formatWakeTimeCompact(row.snoozedUntil!),
        }),
      ),
    ]);
  }, [structure]);
  if (items.length === 0) {
    const { icon, empty } = LIFECYCLE_SCREENS.snoozed;
    return <EmptyState icon={icon} title={empty.title} body={empty.body} />;
  }
  return (
    <FlatList
      testID="lifecycle-list-snoozed"
      data={items}
      keyExtractor={(item) => (item.kind === 'header' ? `h-${item.label}` : item.chatId)}
      renderItem={({ item }) =>
        item.kind === 'header' ? (
          <ProjectHeader label={item.label} />
        ) : (
          <ChatRowItem chatId={item.chatId} position={item.pos} trailing={item.trailing} />
        )
      }
    />
  );
}
