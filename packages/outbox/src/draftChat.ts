const creating = new Map<string, Promise<string>>();

/**
 * The chat a new-chat draft becomes, created at most once: Send and Call both
 * ask for it and get the same id, whether it was made a moment ago, by the
 * other button, or before a restart (`committed`). The draft's id is the
 * spawn's `localId`, so the server answers a repeat with the same chat.
 */
export function ensureDraftChat(
  draftId: string,
  draft: {
    committed: string | undefined;
    create(localId: string): Promise<string>;
    commit(chatId: string): void;
  },
): Promise<string> {
  if (draft.committed !== undefined) return Promise.resolve(draft.committed);
  let pending = creating.get(draftId);
  if (!pending) {
    pending = draft
      .create(draftId)
      .then((chatId) => {
        draft.commit(chatId);
        return chatId;
      })
      .finally(() => creating.delete(draftId));
    creating.set(draftId, pending);
  }
  return pending;
}
