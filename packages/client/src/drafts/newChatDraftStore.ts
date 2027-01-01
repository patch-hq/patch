// Drafts of chats not yet started: an id, the host and folder it will spawn on, an optional model, and the
// unsent text. The server owns them, so every surface lists the same drafts; this copy is cached on the
// device so a reload while offline keeps what was typed. A draft is kept while it has text, attachments, or
// a dictation still speaking into it.

import { createAccountStore } from '../stores/accountStore.js';
import { errorCopy, type NewChatDraftBody, type WireEvent } from '@patch/wire';
import { draftsPlatform, platform, whenConfigured } from '../platform.js';
import { draftRefused, storageWorked } from '../lib/storageRefused.js';
import { sayReplaced } from './replaced.js';
import { createDraftSync } from './sync.js';
import { hasDraftText } from './text.js';

export const NEW_CHAT_DRAFTS_KEY = 'patch.newChatDrafts.v1';

export interface NewChatDraftFailure {
  sentence: string;
  detail?: string;
  at: number;
}

export interface NewChatDraft {
  id: string;
  folder: string;
  hostId?: string;
  text: string;
  model?: string;
  /** The chat this draft continues; sending it spawns the chat linked to that one. */
  continuedFrom?: string;
  /** The chat this draft became once Send or Call created it. Never synced: the next button reuses it. */
  chatId?: string;
  /** Why the chat this draft tried to start was refused. Never synced. */
  failure?: NewChatDraftFailure;
  updatedAt: number;
}

type Entry = NewChatDraftBody & { updatedAt: number };

/** Put the words of `was` back under whatever is typed by now; a draft removed meanwhile comes back whole. */
function putBack(was: NewChatDraft): void {
  const { drafts, restore, update } = useNewChatDraftStore.getState();
  const now = drafts[was.id];
  if (now === undefined) restore(was);
  else update(was.id, { text: hasDraftText(now.text) ? `${now.text}\n${was.text}` : was.text });
}

const sync = createDraftSync<NewChatDraft>({
  shown: (id, draft): boolean => useNewChatDraftStore.getState().drafts[id]?.text === draft.text,
  // What another device wrote, dropped unseen because an edit made here goes over it: said, and put back under what is typed.
  lost: (id, draft) => {
    const mine = useNewChatDraftStore.getState().drafts[id];
    if (mine !== undefined && draft.text !== mine.text) {
      sayReplaced(draft.text, () => putBack(draft));
    }
  },
  lane: (id) => `draft/new-chat/${id}`,
  event(id): WireEvent {
    const draft = keptText(id);
    return draft
      ? { type: 'new_chat_draft.set', draft: toBody(draft) }
      : { type: 'new_chat_draft.remove', id };
  },
});

function freeFiles(id: string): void {
  draftsPlatform().attachments.getState().discardAll(id, { kind: 'new-chat-draft', draftId: id });
}

function keptText(id: string): NewChatDraft | undefined {
  const draft = useNewChatDraftStore.getState().drafts[id];
  return draft && hasDraftText(draft.text) ? draft : undefined;
}

function toBody(d: NewChatDraft): NewChatDraftBody {
  return {
    id: d.id,
    folder: d.folder,
    text: d.text,
    ...(d.hostId ? { hostId: d.hostId } : {}),
    ...(d.model ? { model: d.model } : {}),
    ...(d.continuedFrom ? { continuedFrom: d.continuedFrom } : {}),
  };
}

/** A server entry as the draft it describes, keeping what only this device knows: the failure and the chat it became. */
function fromServer(e: Entry, prior: NewChatDraft | undefined): NewChatDraft {
  return {
    ...toBody(e),
    ...(prior?.failure ? { failure: prior.failure } : {}),
    ...(prior?.chatId !== undefined ? { chatId: prior.chatId } : {}),
    updatedAt: e.updatedAt,
  };
}

const isFailure = (f: unknown): f is NewChatDraftFailure => {
  const x = f as Partial<NewChatDraftFailure> | null;
  return !!x && typeof x.sentence === 'string' && typeof x.at === 'number';
};

function load(): { drafts: Record<string, NewChatDraft>; order: string[] } {
  const raw = platform().storage.getString(NEW_CHAT_DRAFTS_KEY);
  if (raw === undefined) return { drafts: {}, order: [] };
  try {
    const p = JSON.parse(raw) as { drafts?: unknown; order?: unknown };
    const drafts: Record<string, NewChatDraft> = {};
    for (const [id, d] of Object.entries(p.drafts as Record<string, Partial<NewChatDraft>>)) {
      if (typeof d.folder !== 'string' || typeof d.text !== 'string') continue;
      drafts[id] = {
        id,
        folder: d.folder,
        text: d.text,
        ...(typeof d.model === 'string' ? { model: d.model } : {}),
        ...(typeof d.hostId === 'string' ? { hostId: d.hostId } : {}),
        ...(typeof d.continuedFrom === 'string' ? { continuedFrom: d.continuedFrom } : {}),
        ...(typeof d.chatId === 'string' ? { chatId: d.chatId } : {}),
        ...(isFailure(d.failure) ? { failure: d.failure } : {}),
        updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : 0,
      };
    }
    return { drafts, order: ordered(drafts, Array.isArray(p.order) ? (p.order as string[]) : []) };
  } catch (err) {
    platform().toast.error(errorCopy.title('draftNotSaved'), { detail: err as Error });
    return { drafts: {}, order: [] };
  }
}

/** `order` limited to drafts that exist, with those it misses first-listed in `added`, then the rest, appended. */
function ordered(
  drafts: Record<string, NewChatDraft>,
  order: string[],
  added: string[] = [],
): string[] {
  const next = order.filter((id) => id in drafts);
  for (const id of added) if (id in drafts && !next.includes(id)) next.unshift(id);
  for (const id of Object.keys(drafts)) if (!next.includes(id)) next.push(id);
  return next;
}

export const newDraftId = (): string =>
  `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** Whether the draft is worth keeping: it has text, attachments, or a dictation still speaking into it. */
export function isKeptDraft(d: { id: string; text: string }): boolean {
  return (
    hasDraftText(d.text) ||
    (draftsPlatform().attachments.getState().byKey[d.id]?.length ?? 0) > 0 ||
    draftsPlatform().holds(d.id)
  );
}

interface NewChatDraftStore {
  drafts: Record<string, NewChatDraft>;
  order: string[];
  /** Start a draft, under `id` when the caller already named it (a page minting its id before it is on screen). */
  create(folder?: string, id?: string): string;
  /** Edit a draft. Only new words move it to the front; a patch that changes nothing is not an edit. */
  update(
    id: string,
    patch: Partial<Pick<NewChatDraft, 'folder' | 'text' | 'model' | 'hostId'>>,
  ): void;
  /** Bring back a draft that is gone, as a new edit. */
  restore(draft: NewChatDraft): void;
  /** Record the chat this draft became, or `null` to forget it. */
  commitChat(id: string, chatId: string | null): void;
  /** A first send was refused: keep `text` and record why. */
  markFailed(id: string, text: string, failure: Omit<NewChatDraftFailure, 'at'>): void;
  clearFailure(id: string): void;
  /** The draft became a chat: drop it. Its files went with the message. */
  remove(id: string): void;
  /** The user threw the draft away: drop it and free the files attached to it. */
  discard(id: string): void;
  /** Drop every draft that is not worth keeping, except `keepId`. */
  pruneBlank(keepId?: string): void;
  get(id: string): NewChatDraft | undefined;
  isFocused(id: string): boolean;
  /** Whether the draft has focus. On blur, returns the draft's text if a newer server update was held back meanwhile. */
  setFocused(id: string, focused: boolean): string | undefined;
  applyList(entries: Entry[]): void;
  applyUpdated(draft: NewChatDraftBody, updatedAt: number, from?: string, instead?: number): void;
  applyRemoved(id: string, updatedAt: number, from?: string, instead?: number): void;
  _reset(): void;
}

export const useNewChatDraftStore = createAccountStore<NewChatDraftStore>((set, get) => {
  const commit = (
    drafts: Record<string, NewChatDraft>,
    added: string[] = [],
    front?: string,
  ): void => {
    const order = ordered(
      drafts,
      front ? [front, ...get().order.filter((x) => x !== front)] : get().order,
      added,
    );
    try {
      platform().storage.set(NEW_CHAT_DRAFTS_KEY, JSON.stringify({ drafts, order }));
      storageWorked();
    } catch (err) {
      draftRefused(err, 'draftNotSaved');
    }
    set({ drafts, order });
  };
  const replace = (id: string, draft: NewChatDraft, front = false): void =>
    commit({ ...get().drafts, [id]: draft }, [], front ? id : undefined);
  const without = (id: string): Record<string, NewChatDraft> => {
    const drafts = { ...get().drafts };
    delete drafts[id];
    return drafts;
  };

  /** What the server holds for the draft is now what is here; when it is the answer to a write that lost, say what it replaced. */
  const take = (id: string, draft: NewChatDraft | null, instead: number | undefined): void => {
    const mine = get().drafts[id];
    if (instead !== undefined && mine !== undefined && mine.text !== draft?.text) {
      sayReplaced(mine.text, () => putBack(mine));
    }
    if (draft === null) {
      if (id in get().drafts) commit(without(id));
    } else commit({ ...get().drafts, [id]: draft }, [id]);
  };

  return {
    drafts: {},
    order: [],

    create(folder, id = newDraftId()) {
      replace(id, { id, folder: folder ?? '', text: '', updatedAt: Date.now() }, true);
      return id;
    },

    update(id, patch) {
      const cur = get().drafts[id];
      if (!cur) return;
      const fields = Object.keys(patch) as (keyof typeof patch)[];
      if (fields.every((field) => patch[field] === cur[field])) return;
      const next = { ...cur, ...patch, updatedAt: Date.now() };
      replace(id, next, next.text !== cur.text);
      if (hasDraftText(next.text) || hasDraftText(cur.text) || sync.owes(id)) sync.owe(id);
    },

    restore(draft) {
      replace(draft.id, { ...draft, updatedAt: Date.now() }, true);
      sync.owe(draft.id);
    },

    commitChat(id, chatId) {
      const cur = get().drafts[id];
      if (!cur) return;
      const { chatId: _prior, ...rest } = cur;
      replace(id, chatId === null ? rest : { ...rest, chatId });
    },

    markFailed(id, text, failure) {
      const cur = get().drafts[id];
      if (!cur) return;
      replace(
        id,
        { ...cur, text, failure: { ...failure, at: Date.now() }, updatedAt: Date.now() },
        true,
      );
      if (hasDraftText(text)) sync.owe(id);
    },

    clearFailure(id) {
      const cur = get().drafts[id];
      if (!cur?.failure) return;
      const { failure: _failure, ...rest } = cur;
      replace(id, rest);
    },

    remove(id) {
      if (!get().drafts[id]) return;
      sync.drop(id);
      commit(without(id));
      sync.owe(id, true);
    },

    discard(id) {
      freeFiles(id);
      get().remove(id);
    },

    pruneBlank(keepId) {
      const dead = Object.values(get().drafts).filter((d) => d.id !== keepId && !isKeptDraft(d));
      if (dead.length === 0) return;
      const drafts = { ...get().drafts };
      for (const { id } of dead) {
        delete drafts[id];
        freeFiles(id);
      }
      commit(drafts);
    },

    get: (id) => get().drafts[id],
    isFocused: sync.isFocused,

    setFocused(id, focused) {
      const update = sync.focus(id, focused);
      if (!update) return undefined;
      take(id, update.value, update.instead);
      return update.value?.text ?? '';
    },

    applyList(entries) {
      const incoming = new Set(entries.map((e) => e.id));
      const drafts = { ...get().drafts };
      for (const e of entries) {
        if (sync.owes(e.id)) continue;
        const draft = fromServer(e, drafts[e.id]);
        if (sync.isFocused(e.id)) sync.hold(e.id, draft);
        else drafts[e.id] = draft;
      }
      for (const id of Object.keys(drafts)) {
        if (
          incoming.has(id) ||
          sync.owes(id) ||
          sync.isFocused(id) ||
          !hasDraftText(drafts[id]!.text)
        )
          continue;
        delete drafts[id];
      }
      commit(
        drafts,
        entries.map((e) => e.id),
      );
    },

    applyUpdated(body, updatedAt, from, instead) {
      if (sync.isOwnEcho(body.id, from)) return;
      const draft = fromServer({ ...body, updatedAt }, get().drafts[body.id]);
      if (sync.isFocused(body.id)) return sync.hold(body.id, draft, instead);
      if (sync.blocks(body.id, instead)) return;
      take(body.id, draft, instead);
    },

    applyRemoved(id, _updatedAt, from, instead) {
      if (sync.isOwnEcho(id, from)) return;
      if (sync.isFocused(id)) return sync.hold(id, null, instead);
      if (sync.blocks(id, instead)) return;
      take(id, null, instead);
    },

    _reset() {
      sync.reset();
      platform().storage.remove(NEW_CHAT_DRAFTS_KEY);
      set({ drafts: {}, order: [] });
    },
  };
});

whenConfigured(() => useNewChatDraftStore.setState(load()));
