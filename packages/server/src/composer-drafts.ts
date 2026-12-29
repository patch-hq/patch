// Server-owned composer drafts (spec/14 § Composer, spec/15 § Composer).
//
// One entry per chatId: the unsent text sitting in that chat's composer,
// followed onto every surface that has the chat open. The SERVER holds this,
// not the host — a chat's host can be asleep, but the server is always up
// and every surface talks to it directly (spec/01 § Responsibilities).
//
// Persisted as one file, `<dataDir>/composer-drafts.json` — a chatId -> entry
// map, the same shape the web store kept in its own `localStorage` blob
// before this. `dataDir` is optional (a bare-registry test has nowhere to
// persist): the store still works, in memory only, for the life of the
// process. NO FALLBACK: a corrupt file is reported and the store starts
// empty, never a silently-wrong draft.

import { join } from 'node:path';
import type { Logger } from 'pino';
import { readDraftFile, writeDraftFile } from './draft-file.js';
import { editTime, REMOVAL_KEPT_MS, type DraftVerdict } from './draft-order.js';

/** When the person made an edit, as the write says it: see `draft-order.ts`. */
export interface EditStamp {
  at?: number | undefined;
  sentAt?: number | undefined;
}

/**
 * True when `text` is a real draft — not empty, not whitespace-only. Same
 * rule as the clients' `hasDraftText` (`packages/client/src/drafts/text.ts`): typing and then
 * deleting again must leave nothing behind here either, or the server would
 * disagree with every surface about whether a chat has a draft.
 */
export function hasDraftText(text: string): boolean {
  return text.trim() !== '';
}

/**
 * The key a surface's new-chat composer types into before any chat exists. It
 * belongs to no chat, so it is never a server draft: stored, it would be
 * handed to every surface's new-chat composer as if it were theirs.
 */
export const NEW_CHAT_PLACEHOLDER_ID = 'new';

export interface ComposerDraftEntry {
  chatId: string;
  text: string;
  updatedAt: number;
}

export type ComposerDraftChange =
  | { type: 'set'; chatId: string; text: string; updatedAt: number; by?: string }
  | { type: 'cleared'; chatId: string; updatedAt: number; by?: string };

interface StoredDraft {
  text: string;
  updatedAt: number;
}

export class ComposerDraftStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn'> | undefined;
  private readonly nowMs: () => number;
  private drafts: Record<string, StoredDraft>;
  private readonly handlers = new Set<(change: ComposerDraftChange) => void>();

  constructor(opts: { dataDir?: string; logger?: Pick<Logger, 'warn'>; nowMs?: () => number }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'composer-drafts.json') : null;
    this.logger = opts.logger;
    this.nowMs = opts.nowMs ?? ((): number => Date.now());
    this.drafts = this.load();
  }

  private load(): Record<string, StoredDraft> {
    const out: Record<string, StoredDraft> = {};
    for (const [chatId, value] of readDraftFile(this.path, 'composer-drafts', this.logger)) {
      const entry = value as Partial<StoredDraft> | null;
      if (
        chatId !== NEW_CHAT_PLACEHOLDER_ID &&
        typeof entry === 'object' &&
        entry !== null &&
        typeof entry.text === 'string' &&
        typeof entry.updatedAt === 'number' &&
        // An empty text is a removal kept to refuse an older edit that arrives late; it is not kept for ever.
        (hasDraftText(entry.text) ||
          (entry.text === '' && entry.updatedAt > this.nowMs() - REMOVAL_KEPT_MS))
      ) {
        out[chatId] = { text: entry.text, updatedAt: entry.updatedAt };
      }
    }
    return out;
  }

  private persist(): void {
    const oldest = this.nowMs() - REMOVAL_KEPT_MS;
    this.drafts = Object.fromEntries(
      Object.entries(this.drafts).filter(([, d]) => d.text !== '' || d.updatedAt > oldest),
    );
    writeDraftFile(this.path, 'composer-drafts', this.drafts, this.logger);
  }

  private emit(change: ComposerDraftChange): void {
    for (const h of this.handlers) {
      try {
        h(change);
      } catch (err) {
        this.logger?.warn(
          { err: (err as Error).message, type: change.type },
          'composer-drafts: change handler threw',
        );
      }
    }
  }

  /**
   * Every draft the account currently has — the cold-start snapshot a
   * newly-connecting surface needs (`composer_draft.list`, sent once right
   * after `auth.ok`).
   */
  list(): ComposerDraftEntry[] {
    return Object.entries(this.drafts)
      .filter(([, d]) => d.text !== '')
      .map(([chatId, d]) => ({ chatId, ...d }));
  }

  get(chatId: string): ComposerDraftEntry | undefined {
    const d = this.drafts[chatId];
    return d && d.text !== '' ? { chatId, ...d } : undefined;
  }

  /** What is held for `chatId` where an edit older than it must lose: its text, or '' for a removal. */
  private newerThan(chatId: string, at: number): DraftVerdict | null {
    const held = this.drafts[chatId];
    if (held === undefined || held.updatedAt <= at) return null;
    return { applied: false, text: held.text === '' ? null : held.text, updatedAt: held.updatedAt };
  }

  /**
   * Record what a surface's composer holds for `chatId`, stamped with the
   * server's own receipt time — the newest-write-wins clock every surface
   * compares against before applying an incoming draft over a newer local
   * edit still in flight. Whitespace-only or empty text is not a draft
   * (`hasDraftText`) and is a CLEAR instead, so the store never grows a key
   * per chat ever opened.
   */
  set(chatId: string, text: string, by?: string, edit?: EditStamp): DraftVerdict {
    const now = this.nowMs();
    if (chatId === NEW_CHAT_PLACEHOLDER_ID) return { applied: true, updatedAt: now };
    if (!hasDraftText(text)) return this.clear(chatId, by, edit);
    const updatedAt = editTime(now, edit?.at, edit?.sentAt);
    const lost = this.newerThan(chatId, updatedAt);
    if (lost) return lost;
    this.drafts = { ...this.drafts, [chatId]: { text, updatedAt } };
    this.persist();
    this.emit({ type: 'set', chatId, text, updatedAt, ...(by ? { by } : {}) });
    return { applied: true, updatedAt };
  }

  /**
   * Drop `chatId`'s draft — its text was sent, its composer was emptied back
   * out, or the chat was deleted. Always emits, even when there was nothing
   * to drop, so every surface is told to drop its own local copy too (a
   * surface that typed something then went offline before the clear reached
   * the server must still hear about it once reconnected).
   */
  clear(chatId: string, by?: string, edit?: EditStamp): DraftVerdict {
    const updatedAt = editTime(this.nowMs(), edit?.at, edit?.sentAt);
    const lost = this.newerThan(chatId, updatedAt);
    if (lost) return lost;
    // Kept as an empty entry, so an edit made before this removal that arrives after it cannot bring the draft back.
    this.drafts = { ...this.drafts, [chatId]: { text: '', updatedAt } };
    this.persist();
    this.emit({ type: 'cleared', chatId, updatedAt, ...(by ? { by } : {}) });
    return { applied: true, updatedAt };
  }

  onChange(handler: (change: ComposerDraftChange) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
}
