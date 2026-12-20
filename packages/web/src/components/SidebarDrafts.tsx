// Drafts: unsent new chats, switchable from the sidebar.

import { useEffect, useRef, type JSX } from 'react';
import { FileText } from 'lucide-react';
import { CloseIcon } from './icons.js';
import { hrefOf } from '../layout/url.js';
import { useOpenable } from '../lib/useOpenable.js';
import { focusedRef } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { useDraftTaskStore } from '../stores/draftTaskStore.js';
import { isKeptDraft, useNewChatDraftStore, type NewChatDraft } from '@patch/client';

export function DraftRow({ draft, title }: { draft: NewChatDraft; title: string }): JSX.Element {
  const ref: Ref = { kind: 'newChat', draft: draft.id };
  const open = useOpenable(ref);
  const active = useLayoutStore((s) => {
    const shown = focusedRef(s);
    return shown?.kind === 'newChat' && shown.draft === draft.id;
  });
  const removeDraft = useNewChatDraftStore((s) => s.remove);
  return (
    <>
      <a
        href={hrefOf(ref)}
        className={`sb-row draft-row ${active ? 'active' : ''}`}
        data-testid={`draft-row-${draft.id}`}
        onClick={open.onClick}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        <FileText size={14} aria-hidden className="draft-glyph" />
        <span className="name">{title}</span>
        {draft.failure ? (
          <span className="preview draft-failed" data-testid={`draft-failed-${draft.id}`}>
            Failed · {draft.failure.sentence}
          </span>
        ) : draft.folder ? (
          <span className="preview">{draft.folder.split('/').filter(Boolean).slice(-1)[0]}</span>
        ) : null}
        <span className="row-when">
          <button
            type="button"
            className="pin-btn draft-discard"
            data-testid={`draft-discard-${draft.id}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              // The files attached to it go too (nothing orphaned on disk).
              useComposerAttachmentStore
                .getState()
                .discardAll(draft.id, { kind: 'new-chat-draft', draftId: draft.id });
              removeDraft(draft.id);
            }}
            title="Discard draft"
            aria-label="Discard draft"
          >
            <CloseIcon size={16} />
          </button>
        </span>
      </a>
      {open.menu}
    </>
  );
}

/** What a draft row reads: its text, else its first attachment's name, cut to 42 characters. */
function draftTitle(
  d: NewChatDraft,
  attachments: ReturnType<typeof useComposerAttachmentStore.getState>['byKey'],
): string {
  const text = d.text.trim() || (attachments[d.id]?.[0]?.name ?? '');
  const chars = Array.from(text);
  return chars.length > 42 ? `${chars.slice(0, 42).join('')}…` : text;
}

/** The kept drafts, newest first. */
function useKeptDrafts(): NewChatDraft[] {
  const drafts = useNewChatDraftStore((s) => s.drafts);
  const order = useNewChatDraftStore((s) => s.order);
  return order.map((id) => drafts[id]).filter((d): d is NewChatDraft => !!d && isKeptDraft(d));
}

/** Drafts started from this task (spec/14 § Tasks view): drawn under it, not in Drafts. */
export function TaskDrafts({ taskId }: { taskId: string }): JSX.Element | null {
  const rows = useKeptDrafts();
  const draftTask = useDraftTaskStore((s) => s.draftTask);
  const attachments = useComposerAttachmentStore((s) => s.byKey);
  const mine = rows.filter((d) => draftTask[d.id] === taskId);
  if (mine.length === 0) return null;
  return (
    <>
      {mine.map((d) => (
        <DraftRow key={d.id} draft={d} title={draftTitle(d, attachments)} />
      ))}
    </>
  );
}

/**
 * Drafts section (spec/14 § New chat drafts) — unsent new chats the user has
 * text in but hasn't sent. Only drafts with actual text show (a blank just-
 * opened draft isn't clutter). Clicking a row reopens that draft; × discards.
 */
export function DraftsSection({
  drawnTaskIds,
}: {
  /** Tasks the Tasks grouping is drawing, with their drafts; absent when it is not on. */
  drawnTaskIds?: ReadonlySet<string>;
}): JSX.Element | null {
  // Re-render when a draft gains or loses its attachments.
  const attachments = useComposerAttachmentStore((s) => s.byKey);
  const draftTask = useDraftTaskStore((s) => s.draftTask);
  // A draft started from a task is drawn under it, but only where that task is
  // drawn: in a collapsed area, or with its area gone, it stays here so it is
  // never in neither place.
  const rows = useKeptDrafts().filter((d) => !drawnTaskIds?.has(draftTask[d.id] ?? ''));

  // A saved draft appears without the user expanding anything, and the band it
  // appears in may well be scrolled away from its top (opening Channels leaves
  // it there), which put the new row above the fold — indistinguishable from
  // the draft not having saved. Bring it into view when — and only when — a
  // draft id that wasn't listed before shows up: this section re-renders on
  // every keystroke, and none of those may move the list.
  //
  // The HEADER is the anchor, not the section: enough drafts and the section is
  // taller than the band, so scrolling the section can only ever align one of
  // its edges. A new draft leads the list (`draftStore.create` prepends), so
  // the header's edge is the one that puts both it and the new row on screen.
  const headRef = useRef<HTMLDivElement>(null);
  const listedRef = useRef<string[] | null>(null);
  const listed = rows.map((d) => d.id).join('\u0000');
  useEffect(() => {
    const ids = listed === '' ? [] : listed.split('\u0000');
    const before = listedRef.current;
    listedRef.current = ids;
    // First render lists what was already there — nothing has "appeared".
    if (before === null) return;
    if (!ids.some((id) => !before.includes(id))) return;
    headRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [listed]);

  if (rows.length === 0) return null;
  return (
    <section className="sb-folder" data-testid="drafts-section">
      <div className="folder-head" ref={headRef}>
        Drafts
      </div>
      {rows.map((d) => {
        return <DraftRow key={d.id} draft={d} title={draftTitle(d, attachments)} />;
      })}
    </section>
  );
}
