// How each entry of the Chats tab's list (lib/chatList.ts) is drawn.

import React from 'react';
import { useRouter } from 'expo-router';
import { Inbox, MessageCircle } from 'lucide-react-native';
import type { ListEntry } from '../../lib/chatList';
import { EMPTY_STATES } from '../../lib/emptyStates';
import type { TaskListEntry } from '../../lib/tasksGrouping';
import { ChatRowItem } from '../ChatRow';
import { EmptyState } from '../EmptyState';
import { DraftsSection } from './DraftsSection';
import { ManagerRow } from './ManagerCard';
import { ProjectHeader, SnoozedLine } from './ProjectCard';
import { RecentFolders } from './RecentFolders';

const EMPTY = {
  chats: { icon: MessageCircle, copy: EMPTY_STATES.chats },
  search: { icon: MessageCircle, copy: EMPTY_STATES.chatSearch },
  unread: { icon: Inbox, copy: EMPTY_STATES.attentionEmpty },
  state: { icon: MessageCircle, copy: EMPTY_STATES.inState },
};

export function ListEntryView({
  entry,
  renderTask,
}: {
  entry: ListEntry;
  renderTask: (entry: TaskListEntry) => React.ReactElement;
}): React.ReactElement {
  const router = useRouter();
  switch (entry.kind) {
    case 'manager':
      return <ManagerRow chatId={entry.chatId} />;
    case 'drafts':
      return <DraftsSection />;
    case 'header':
      return <ProjectHeader label={entry.label} project={entry.project} />;
    case 'row':
      return <ChatRowItem chatId={entry.chatId} position={entry.pos} />;
    case 'snoozed-line':
      return <SnoozedLine {...entry} />;
    case 'tasks':
      return renderTask(entry.entry);
    case 'recent':
      return <RecentFolders shown={entry.shown} />;
    case 'empty': {
      const { icon, copy } = EMPTY[entry.reason];
      return (
        <EmptyState
          icon={icon}
          title={copy.title}
          body={copy.body}
          {...(entry.reason === 'chats'
            ? { action: { label: 'New chat', onPress: () => router.push('/new-chat') } }
            : {})}
        />
      );
    }
  }
}
