// The desktop's lifecycle query: the shared paging, with the chats-moved hint as its refetch signal.
import { useReducer } from 'react';
import type { ChatQuery } from '@patch/wire';
import { useChatQuery as useSharedChatQuery, type ChatQueryState } from '@patch/client';
import { api } from '../api/rest.js';
import { useRefetchOnChatsMoved } from './chatsMoved.js';

export function useChatQuery(query: ChatQuery): ChatQueryState {
  const [moved, bump] = useReducer((n: number) => n + 1, 0);
  useRefetchOnChatsMoved(bump);
  return useSharedChatQuery(query, {
    queryChats: (req, signal) => api.queryChats(req, signal),
    moved,
  });
}
