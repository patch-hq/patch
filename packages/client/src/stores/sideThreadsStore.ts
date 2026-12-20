// The per-chat bookkeeping of a side thread's tabs (spec/14 § Side threads panel): which tab is
// active, the trigger's not-yet-sent draft, and the new tab a request is expecting. The list of
// tabs is derived from the chat's branch graph, not stored here. A surface builds its own store
// from this core and adds the state of its own panel; `onOpen` is how that panel learns, in the
// same update, that a tab was opened.

/** Sentinel "tab" for a side thread triggered but not sent yet: the host mints branch ids, so there is no branch to open until the first message sends. */
export const DRAFT_TAB_ID = '__side-thread-draft__';

/** A side thread trigger's quote-and-fork-point, before it has a branch. */
export interface SideThreadDraft {
  seq: number;
  /** The message text it hangs off, shown as "Off <quotedMessage>". */
  quotedMessage: string;
  /** Set when triggered from inside another side thread's own tab. */
  fromBranchId?: string;
}

export interface SideThreadsCore {
  /** The active tab (a branchId, or DRAFT_TAB_ID) per chat. */
  activeTabByChatId: Record<string, string>;
  /** "The next new side-thread branch this chat's graph grows is the one to open", set when the request goes out. */
  pendingNewTab: Record<string, boolean>;
  draftByChatId: Record<string, SideThreadDraft>;
  expectNewTab(chatId: string): void;
  /** The request that armed `expectNewTab` never went out. */
  cancelNewTab(chatId: string): void;
  openThread(chatId: string, branchId: string): void;
  openDraft(chatId: string, draft: SideThreadDraft): void;
  closeDraft(chatId: string): void;
  setActiveTab(chatId: string, branchId: string): void;
}

const omit = <T>(map: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _dropped, ...rest } = map;
  return rest;
};

export function createSideThreadsCore<X extends object = object>(
  set: (update: (state: SideThreadsCore & X) => Partial<SideThreadsCore>) => void,
  onOpen: (state: SideThreadsCore & X, chatId: string, tab: string) => Partial<X> = () => ({}),
): SideThreadsCore {
  return {
    activeTabByChatId: {},
    pendingNewTab: {},
    draftByChatId: {},
    expectNewTab: (chatId) =>
      set((s) => ({ pendingNewTab: { ...s.pendingNewTab, [chatId]: true } })),
    cancelNewTab: (chatId) => set((s) => ({ pendingNewTab: omit(s.pendingNewTab, chatId) })),
    openThread: (chatId, branchId) =>
      set((s) => ({
        // A sent draft stays up until the host reports its branch, so nothing jumps meanwhile; this is the swap.
        draftByChatId: s.pendingNewTab[chatId] ? omit(s.draftByChatId, chatId) : s.draftByChatId,
        activeTabByChatId: { ...s.activeTabByChatId, [chatId]: branchId },
        pendingNewTab: omit(s.pendingNewTab, chatId),
        ...onOpen(s, chatId, branchId),
      })),
    openDraft: (chatId, draft) =>
      set((s) => ({
        activeTabByChatId: { ...s.activeTabByChatId, [chatId]: DRAFT_TAB_ID },
        draftByChatId: { ...s.draftByChatId, [chatId]: draft },
        ...onOpen(s, chatId, DRAFT_TAB_ID),
      })),
    closeDraft: (chatId) => set((s) => ({ draftByChatId: omit(s.draftByChatId, chatId) })),
    setActiveTab: (chatId, branchId) =>
      set((s) => ({ activeTabByChatId: { ...s.activeTabByChatId, [chatId]: branchId } })),
  };
}
