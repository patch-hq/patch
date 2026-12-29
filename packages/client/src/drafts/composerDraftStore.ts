// The unsent text of each existing chat's composer: one entry per chat, restored when the chat is opened and
// never carried into another. The server owns it, so every open surface hears an edit; this copy is cached
// per chat on the device so a reload while offline keeps what was typed.

import { createAccountStore } from '../stores/accountStore.js';
import type { WireEvent } from '@patch/wire';
import { chatRemoved } from '../chat/store.js';
import { platform, whenConfigured } from '../platform.js';
import { draftRefused, storageWorked } from '../lib/storageRefused.js';
import { sayReplaced } from './replaced.js';
import { createDraftSync } from './sync.js';
import { hasDraftText } from './text.js';

export const COMPOSER_DRAFT_PREFIX = 'patch.composerDraft:';

const sync = createDraftSync<string>({
  shown: (chatId, text): boolean => useComposerDraftStore.getState().drafts[chatId] === text,
  // What another device wrote, dropped unseen because an edit made here goes over it: said, and put back under what is typed.
  lost: (chatId, text) => {
    if (text !== useComposerDraftStore.getState().drafts[chatId]) {
      sayReplaced(text, () => useComposerDraftStore.getState().insertLine(chatId, text));
    }
  },
  lane: (chatId) => `draft/composer/${chatId}`,
  event: (chatId): WireEvent => {
    const text = useComposerDraftStore.getState().drafts[chatId];
    return text === undefined
      ? { type: 'composer_draft.clear', chatId }
      : { type: 'composer_draft.set', chatId, text };
  },
});

function persist(chatId: string, text: string | undefined): void {
  try {
    if (text !== undefined) platform().storage.set(COMPOSER_DRAFT_PREFIX + chatId, text);
    else platform().storage.remove(COMPOSER_DRAFT_PREFIX + chatId);
    storageWorked();
  } catch (err) {
    draftRefused(err, 'draftNotSaved');
  }
}

function load(): Record<string, string> {
  const drafts: Record<string, string> = {};
  for (const key of platform().storage.keys(COMPOSER_DRAFT_PREFIX)) {
    const text = platform().storage.getString(key);
    if (text !== undefined && hasDraftText(text))
      drafts[key.slice(COMPOSER_DRAFT_PREFIX.length)] = text;
  }
  return drafts;
}

interface ComposerDraftStore {
  /** chatId -> unsent text. A chat with nothing typed has no key. */
  drafts: Record<string, string>;
  /** chatId -> the last text put into the draft by something other than typing; `n` makes a repeat a change. */
  external: Record<string, { text: string; n: number }>;
  get(chatId: string): string;
  setDraft(chatId: string, text: string): void;
  clearDraft(chatId: string): void;
  /** Add `text` on its own line under what is typed. */
  insertLine(chatId: string, text: string): void;
  /** Make `text` the whole draft; the mounted composer shows it. */
  replaceDraft(chatId: string, text: string): void;
  isFocused(chatId: string): boolean;
  /** Whether the composer has focus. On blur, returns the text to show if a newer server update was held back meanwhile. */
  setFocused(chatId: string, focused: boolean): string | undefined;
  applyDraftList(drafts: { chatId: string; text: string; updatedAt: number }[]): void;
  applyDraftUpdated(
    chatId: string,
    text: string,
    updatedAt: number,
    from?: string,
    instead?: number,
  ): void;
  applyDraftCleared(chatId: string, updatedAt: number, from?: string, instead?: number): void;
  _reset(): void;
}

export const useComposerDraftStore = createAccountStore<ComposerDraftStore>((set, get) => {
  const put = (chatId: string, text: string | undefined, push = false): void => {
    const drafts = { ...get().drafts };
    if (text === undefined) delete drafts[chatId];
    else drafts[chatId] = text;
    persist(chatId, text);
    set(push ? { drafts, external: pushed(chatId, text ?? '') } : { drafts });
  };
  /** What the server holds for the draft is now what is here; when it is the answer to a write that lost, say what it replaced. */
  const take = (chatId: string, text: string | null, instead: number | undefined): void => {
    const mine = get().drafts[chatId];
    if (instead !== undefined && mine !== undefined && mine !== text) {
      sayReplaced(mine, () => get().insertLine(chatId, mine));
    }
    if (text === null && !(chatId in get().drafts)) return;
    put(chatId, text ?? undefined, instead !== undefined && text === null);
  };
  const pushed = (chatId: string, text: string) => ({
    ...get().external,
    [chatId]: { text, n: (get().external[chatId]?.n ?? 0) + 1 },
  });

  return {
    drafts: {},
    external: {},

    get: (chatId) => get().drafts[chatId] ?? '',

    setDraft(chatId, text) {
      if (!hasDraftText(text)) return get().clearDraft(chatId);
      if (get().drafts[chatId] === text) return;
      put(chatId, text);
      sync.owe(chatId);
    },

    clearDraft(chatId) {
      sync.drop(chatId);
      if (chatId in get().drafts) put(chatId, undefined);
      sync.owe(chatId, true);
    },

    insertLine(chatId, text) {
      const cur = get().get(chatId);
      get().replaceDraft(chatId, cur.trim().length === 0 ? text : `${cur}\n${text}`);
    },

    replaceDraft(chatId, text) {
      get().setDraft(chatId, text);
      set({ external: pushed(chatId, text) });
    },

    isFocused: sync.isFocused,

    setFocused(chatId, focused) {
      const update = sync.focus(chatId, focused);
      if (!update) return undefined;
      take(chatId, update.value, update.instead);
      return update.value ?? '';
    },

    applyDraftList(entries) {
      const incoming = new Set(entries.map((e) => e.chatId));
      const drafts = { ...get().drafts };
      for (const { chatId, text } of entries) {
        if (sync.owes(chatId)) continue;
        if (sync.isFocused(chatId)) sync.hold(chatId, text);
        else {
          drafts[chatId] = text;
          persist(chatId, text);
        }
      }
      for (const chatId of Object.keys(drafts)) {
        if (incoming.has(chatId) || sync.owes(chatId) || sync.isFocused(chatId)) continue;
        delete drafts[chatId];
        persist(chatId, undefined);
      }
      set({ drafts });
    },

    applyDraftUpdated(chatId, text, _updatedAt, from, instead) {
      if (sync.isOwnEcho(chatId, from)) return;
      if (sync.isFocused(chatId)) return sync.hold(chatId, text, instead);
      if (sync.blocks(chatId, instead)) return;
      take(chatId, text, instead);
    },

    applyDraftCleared(chatId, _updatedAt, from, instead) {
      if (sync.isOwnEcho(chatId, from)) return;
      if (sync.isFocused(chatId)) {
        // Nothing typed here is unconfirmed, so the text on screen is the draft that was just sent or emptied elsewhere.
        if (instead === undefined && !sync.owes(chatId)) {
          sync.drop(chatId);
          put(chatId, undefined, true);
        } else sync.hold(chatId, null, instead);
        return;
      }
      if (sync.blocks(chatId, instead)) return;
      take(chatId, null, instead);
    },

    _reset() {
      for (const chatId of Object.keys(get().drafts)) persist(chatId, undefined);
      sync.reset();
      set({ drafts: {}, external: {} });
    },
  };
});

whenConfigured(() => useComposerDraftStore.setState({ drafts: load() }));

export function getComposerDraft(chatId: string): string {
  return useComposerDraftStore.getState().get(chatId);
}

/** Whether the user has words in the chat's composer, as the deck asks before it lets a card leave with them. */
export function composerHasWords(chatId: string): boolean {
  return getComposerDraft(chatId).trim() !== '';
}

export function setComposerDraft(chatId: string, text: string): void {
  useComposerDraftStore.getState().setDraft(chatId, text);
}

/** Drop `chatId`'s draft: its text was sent, or the chat is gone. */
export function clearComposerDraft(chatId: string): void {
  useComposerDraftStore.getState().clearDraft(chatId);
}

// Only removing a chat drops its unsent draft; archiving keeps it.
chatRemoved.subscribe(clearComposerDraft);
