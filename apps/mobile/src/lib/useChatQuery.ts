// A lifecycle screen's query: the shared paging, refetched when the roster refreshes (`chats.moved`
// and a reconnect both cause that). A query that has never answered says why; one with rows on screen keeps them.
import React from 'react';
import { errorCopy, type ChatQuery } from '@patch/wire';
import {
  useChatQuery as useSharedChatQuery,
  useChatStore,
  type ChatQueryState,
} from '@patch/client';
import { api } from '../api/rest';
import { useUiStore } from '../stores/uiStore';

export function useChatQuery(query: ChatQuery): ChatQueryState {
  const moved = useChatStore((s) => s.rosterGeneration);
  const state = useSharedChatQuery(query, {
    queryChats: (req, signal) => api.queryChats(req, signal),
    moved,
  });
  const { error, total } = state;
  const answered = total !== null;
  React.useEffect(() => {
    if (error !== null && !answered) {
      useUiStore.getState().pushError(errorCopy.title('loadChatsFailed'), { detail: error });
    }
  }, [error, answered]);
  return state;
}
