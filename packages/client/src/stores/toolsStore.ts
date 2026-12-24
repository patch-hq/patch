// Tools store — the per-chat set of tools the user has switched OFF in the Tools panel. The OFF set
// is surface-local, persisted per user across reloads, and rides every `chat.input` so the host
// removes the disabled tools from the model's context for the turn.
//
// A copy that cannot be read is told of and read as every tool on: the user switches them off again.

import { createAccountStore } from './accountStore.js';
import { errorCopy } from '@patch/wire';
import { platform, whenConfigured } from '../platform.js';

const STORAGE_KEY = 'patch.tools.disabledByChat.v1';

/** The tools switched off per chat, as last saved; a chat with none left off, or a name that is not text, is not kept. */
function load(): Record<string, string[]> {
  const raw = platform().storage.getString(STORAGE_KEY);
  if (raw === undefined) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new Error('expected an object of chats');
    const out: Record<string, string[]> = {};
    for (const [chatId, list] of Object.entries(parsed)) {
      const names = Array.isArray(list)
        ? list.filter((n): n is string => typeof n === 'string')
        : [];
      if (names.length > 0) out[chatId] = names;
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
  /** chatId → names of tools switched OFF for that chat. */
  disabledByChat: Record<string, string[]>;
  /** Is this tool switched OFF for this chat? */
  isDisabled(chatId: string, name: string): boolean;
  /** The OFF set for this chat (stable empty array when none). */
  disabledFor(chatId: string): string[];
  /** Flip a tool's on/off state for a chat (persisted). */
  toggle(chatId: string, name: string): void;
}

const EMPTY: string[] = [];

export const useToolsStore = createAccountStore<ToolsState>((set, get) => ({
  disabledByChat: {},
  isDisabled(chatId, name) {
    return (get().disabledByChat[chatId] ?? EMPTY).includes(name);
  },
  disabledFor(chatId) {
    return get().disabledByChat[chatId] ?? EMPTY;
  },
  toggle(chatId, name) {
    const cur = get().disabledByChat;
    const list = cur[chatId] ?? EMPTY;
    const nextList = list.includes(name) ? list.filter((n) => n !== name) : [...list, name];
    const next = { ...cur };
    if (nextList.length > 0) next[chatId] = nextList;
    else delete next[chatId];
    persist(next);
    set({ disabledByChat: next });
  },
}));

whenConfigured(() => useToolsStore.setState({ disabledByChat: load() }));
