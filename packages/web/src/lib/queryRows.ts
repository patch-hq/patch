// The snoozed chats the sidebar folds into their project.
import { whenReached } from '@patch/wire';
import { api } from '../api/rest.js';
import { rowFromServer, useChatStore } from '@patch/client';

/** Fold every snoozed chat into the store, a page at a time: the sidebar draws a snoozed project's chats inside the project. */
export async function loadSnoozedChats(): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await whenReached(() =>
      api.queryChats({
        query: { section: 'snoozed' },
        limit: 200,
        ...(cursor !== undefined ? { cursor } : {}),
      }),
    );
    useChatStore.getState().mergeChats(page.chats.map(rowFromServer));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
}
