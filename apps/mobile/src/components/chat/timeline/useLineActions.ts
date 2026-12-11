import React from 'react';
import { type Href, useRouter } from 'expo-router';
import { errorCopy } from '@patch/wire';
import { draftLinkedChat, linkedChatError } from '../../../lib/linkedChat';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { useUiStore } from '../../../stores/uiStore';

export interface LineAction {
  label: string;
  testID: string;
  onPress: () => void;
  disabled?: boolean;
}

/** The actions a line carries, keyed on its type. */
export function useLineActions(entry: ChatEventEntry, chatId: string): LineAction[] {
  const router = useRouter();
  const line = entry.line!;
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = React.useState(false);
  switch (line.type) {
    case 'session_gone':
      return continued
        ? []
        : [
            {
              label: 'Start a linked chat',
              testID: 'session-gone-linked-chat',
              disabled: drafting,
              onPress: () => {
                setDrafting(true);
                draftLinkedChat(chatId).then(
                  (route) => router.push(route as Href),
                  (err: unknown) => {
                    setDrafting(false);
                    useUiStore.getState().pushError(errorCopy.title('linkedChatFailed'), {
                      detail: linkedChatError(err),
                    });
                  },
                );
              },
            },
          ];
    case 'linked_chat':
      return [
        {
          label: 'Open chat',
          testID: 'linked-chat-open',
          onPress: () => router.push(`/chats/${line.chatId}` as Href),
        },
      ];
    default:
      return [];
  }
}
