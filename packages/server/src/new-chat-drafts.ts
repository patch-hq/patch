// Server-owned NEW-CHAT drafts (spec/14 § New chat drafts).
//
// A not-yet-sent new chat: folder + host + model + text. Account-wide, so a
// draft typed on one surface is listed on, and deletable from, every other —
// the same ownership as composer drafts (`composer-drafts.ts`), but keyed by a
// surface-minted draft id rather than a chatId.
//
// Persisted as `<dataDir>/new-chat-drafts.json`, written atomically (temp
// file + rename). A re-derivable store must never take the service down: a
// corrupt file is logged loudly and the store starts empty. `dataDir` is
// optional (a bare-registry test): in memory only then.

import { join } from 'node:path';
import type { Logger } from 'pino';
import type { NewChatDraftBody } from '@patch/wire';
import { hasDraftText, type EditStamp } from './composer-drafts.js';
import { editTime, REMOVAL_KEPT_MS, type DraftVerdict } from './draft-order.js';
import { readDraftFile, writeDraftFile } from './draft-file.js';

export type NewChatDraft = NewChatDraftBody & { updatedAt: number };

export type NewChatDraftChange =
  | { type: 'set'; draft: NewChatDraft; by?: string }
  | { type: 'removed'; id: string; updatedAt: number; by?: string };

export class NewChatDraftStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn'> | undefined;
  private readonly nowMs: () => number;
  private drafts: Record<string, NewChatDraft>;
  private readonly handlers = new Set<(change: NewChatDraftChange) => void>();

  constructor(opts: { dataDir?: string; logger?: Pick<Logger, 'warn'>; nowMs?: () => number }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'new-chat-drafts.json') : null;
    this.logger = opts.logger;
    this.nowMs = opts.nowMs ?? ((): number => Date.now());
    this.drafts = this.load();
  }

  private load(): Record<string, NewChatDraft> {
    const out: Record<string, NewChatDraft> = {};
    for (const [id, value] of readDraftFile(this.path, 'new-chat-drafts', this.logger)) {
      const d = value as Partial<NewChatDraft> | null;
      if (
        typeof d === 'object' &&
        d !== null &&
        typeof d.folder === 'string' &&
        typeof d.text === 'string' &&
        typeof d.updatedAt === 'number' &&
        (hasDraftText(d.text) || (d.text === '' && d.updatedAt > this.nowMs() - REMOVAL_KEPT_MS))
      ) {
        out[id] = {
          id,
          folder: d.folder,
          text: d.text,
          ...(typeof d.hostId === 'string' && d.hostId ? { hostId: d.hostId } : {}),
          ...(typeof d.model === 'string' && d.model ? { model: d.model } : {}),
          ...(typeof d.continuedFrom === 'string' && d.continuedFrom
            ? { continuedFrom: d.continuedFrom }
            : {}),
          updatedAt: d.updatedAt,
        };
      }
    }
    return out;
  }

  private persist(): void {
    const oldest = this.nowMs() - REMOVAL_KEPT_MS;
    this.drafts = Object.fromEntries(
      Object.entries(this.drafts).filter(([, d]) => d.text !== '' || d.updatedAt > oldest),
    );
    writeDraftFile(this.path, 'new-chat-drafts', this.drafts, this.logger);
  }

  private emit(change: NewChatDraftChange): void {
    for (const h of this.handlers) {
      try {
        h(change);
      } catch (err) {
        this.logger?.warn(
          { err: (err as Error).message, type: change.type },
          'new-chat-drafts: change handler threw',
        );
      }
    }
  }

  list(): NewChatDraft[] {
    return Object.values(this.drafts).filter((d) => d.text !== '');
  }

  /** The draft held for `id` where an edit older than it must lose; an empty one is a removal. */
  private newerThan(id: string, at: number): DraftVerdict | null {
    const held = this.drafts[id];
    if (held === undefined || held.updatedAt <= at) return null;
    return { applied: false, text: held.text === '' ? null : held.text, updatedAt: held.updatedAt };
  }

  /** The draft as the server holds it, for telling a device whose write lost. */
  get(id: string): NewChatDraft | undefined {
    const d = this.drafts[id];
    return d && d.text !== '' ? d : undefined;
  }

  /** Record a draft; whitespace-only text is not a draft and is a remove instead. */
  set(draft: NewChatDraftBody, by?: string, edit?: EditStamp): DraftVerdict {
    if (!hasDraftText(draft.text)) return this.remove(draft.id, by, edit);
    const updatedAt = editTime(this.nowMs(), edit?.at, edit?.sentAt);
    const lost = this.newerThan(draft.id, updatedAt);
    if (lost) return lost;
    const stored: NewChatDraft = { ...draft, updatedAt };
    this.drafts = { ...this.drafts, [draft.id]: stored };
    this.persist();
    this.emit({ type: 'set', draft: stored, ...(by ? { by } : {}) });
    return { applied: true, updatedAt };
  }

  /** Always emits when it applies, even when absent, so a surface holding a stale copy drops it. */
  remove(id: string, by?: string, edit?: EditStamp): DraftVerdict {
    const updatedAt = editTime(this.nowMs(), edit?.at, edit?.sentAt);
    const lost = this.newerThan(id, updatedAt);
    if (lost) return lost;
    // Kept as an empty entry, so an edit made before this removal that arrives after it cannot bring the draft back.
    this.drafts = { ...this.drafts, [id]: { id, folder: '', text: '', updatedAt } };
    this.persist();
    this.emit({ type: 'removed', id, updatedAt, ...(by ? { by } : {}) });
    return { applied: true, updatedAt };
  }

  onChange(handler: (change: NewChatDraftChange) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
}
