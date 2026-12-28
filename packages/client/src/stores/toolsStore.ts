// Tools store — the tools switched off per chat, as the Tools panel shows them. The chat's host keeps
// the list and reports it on the chat's row. What the person changes here is an edit: it is shown at
// once, kept across reloads, sent with their next message, and forgotten once the host reports it.
//
// A copy that cannot be read is told of and dropped: the panel shows what the host reports.

import { rowsMoved, useChatStore } from '../chat/store.js';
import { createAccountStore } from './accountStore.js';
import { errorCopy } from '@patch/wire';
import { platform, whenConfigured } from '../platform.js';

const STORAGE_KEY = 'patch.tools.disabledByChat.v1';

/** The edits as last saved; one that is not a list, or that names nothing readable, is not kept. */
function load(): Record<string, string[]> {
  const raw = platform().storage.getString(STORAGE_KEY);
  if (raw === undefined) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new Error('expected an object of chats');
    const out: Record<string, string[]> = {};
    for (const [chatId, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      const names = list.filter((n): n is string => typeof n === 'string');
      // An empty edit is a real one: every tool back on.
      if (names.length > 0 || list.length === 0) out[chatId] = names;
    }
    return out;
  } catch (err) {
    platform().toast.error(errorCopy.title('loadToolsFailed'), { detail: err as Error });
    return {};
  }
}

function persist(disabledByChat: Record<string, string[]>): void {
  platform().storage.set(STORAGE_KEY, JSON.stringify(disabledByChat));
}

interface ToolsState {
  /** chatId → the OFF set the person chose here, until the chat's host reports the same. */
  disabledByChat: Record<string, string[]>;
  /** Is this tool switched OFF for this chat? */
  isDisabled(chatId: string, name: string): boolean;
  /** The OFF set for this chat: the person's edit, else what its host reports (stable empty array when none). */
  disabledFor(chatId: string): string[];
  /** The edit to send with a message, or undefined when nothing was changed here and the host's own list stands. */
  takeEdit(chatId: string): string[] | undefined;
  /** Flip a tool's on/off state for a chat (persisted). */
  toggle(chatId: string, name: string): void;
}

const EMPTY: string[] = [];

const reportedFor = (chatId: string): string[] | undefined =>
  useChatStore.getState().chats[chatId]?.disabledTools;

const sameTools = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name) => b.includes(name));

/** The host's list when an edited chat was last looked at: only a new report settles an edit. */
const lastReported = new Map<string, string[]>();
/** Chats whose edit was sent and not yet reported back: another change must be sent too, even one back to the old list. */
const sent = new Set<string>();

export const useToolsStore = createAccountStore<ToolsState>((set, get) => ({
  disabledByChat: {},
  isDisabled(chatId, name) {
    return get().disabledFor(chatId).includes(name);
  },
  disabledFor(chatId) {
    return get().disabledByChat[chatId] ?? reportedFor(chatId) ?? EMPTY;
  },
  takeEdit(chatId) {
    const edit = get().disabledByChat[chatId];
    if (edit !== undefined) sent.add(chatId);
    return edit;
  },
  toggle(chatId, name) {
    const list = get().disabledFor(chatId);
    const nextList = list.includes(name) ? list.filter((n) => n !== name) : [...list, name];
    const reported = reportedFor(chatId);
    if (reported !== undefined) lastReported.set(chatId, reported);
    if (reported !== undefined && sameTools(nextList, reported) && !sent.has(chatId)) {
      forgetEdit(chatId);
      return;
    }
    const next = { ...get().disabledByChat, [chatId]: nextList };
    persist(next);
    set({ disabledByChat: next });
  },
}));

function forgetEdit(chatId: string): void {
  const { [chatId]: _edit, ...rest } = useToolsStore.getState().disabledByChat;
  persist(rest);
  useToolsStore.setState({ disabledByChat: rest });
}

rowsMoved.subscribe(({ ids, rows }) => {
  const edits = useToolsStore.getState().disabledByChat;
  for (const id of ids) {
    const edit = edits[id];
    const reported = rows[id]?.disabledTools;
    if (edit === undefined || reported === undefined) continue;
    const before = lastReported.get(id);
    if (before !== undefined && sameTools(before, reported)) continue;
    lastReported.set(id, reported);
    sent.delete(id);
    if (sameTools(edit, reported)) forgetEdit(id);
  }
});

/** The chat's OFF set, live. */
export function useDisabledTools(chatId: string | null): string[] {
  const edit = useToolsStore((s) => (chatId === null ? undefined : s.disabledByChat[chatId]));
  const reported = useChatStore((s) =>
    chatId === null ? undefined : s.chats[chatId]?.disabledTools,
  );
  return edit ?? reported ?? EMPTY;
}

whenConfigured(() => useToolsStore.setState({ disabledByChat: load() }));
