// Decision cards (spec/14 § Decision cards): the cards an agent posted with `patch_decide`, pinned
// on the composer one at a time so they cannot scroll away. The note (and any draft edit) is typed
// first; one tap on a yes/no button or a single-choice row answers with it. Multi-choice and text
// cards answer with Send. Settling a card steps to the next.

import { openChatFile } from '../files/openFile.js';
import { openRef } from '../lib/open.js';
import { usePad } from '../lib/pads.js';
import type { JSX, KeyboardEvent } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Link2,
  PanelsTopLeft,
  Pencil,
  X,
} from 'lucide-react';
import {
  DECISION_NOTHING_TO_ADD,
  decisionAnswerProblem,
  decisionLabels,
  offerAccepted,
  type DecisionAction,
  type DecisionView,
} from '@patch/wire';
import { acceptOffer } from '@patch/client';
import { api } from '../api/rest.js';
import { appLinkPath, ContentLink } from './ContentLink.js';
import { Markdown } from './Markdown.js';
import { ImageLightbox } from './ImageLightbox.js';
import { OpenableLink } from './OpenableLink.js';
import { serverUrl } from '../lib/serverOrigin.js';
import { ServerFile } from './ServerFile.js';
import { isPlainEnter, isSubmitChord } from '../lib/submitChord.js';
import { TodoItems } from './TodoItems.js';

/** What the user has typed on a card but not sent, kept across chat switches. Keyed by card id. */
interface DecisionDraft {
  note: string;
  draft?: string;
  picks?: string[];
}
interface DecisionDraftStore {
  drafts: Record<string, DecisionDraft>;
  set(id: string, patch: Partial<DecisionDraft>): void;
  clear(id: string): void;
}
export const useDecisionDraftStore = create<DecisionDraftStore>((set) => ({
  drafts: {},
  set: (id, patch) =>
    set((s) => ({ drafts: { ...s.drafts, [id]: { note: '', ...s.drafts[id], ...patch } } })),
  clear: (id) =>
    set((s) => {
      const { [id]: _gone, ...drafts } = s.drafts;
      return { drafts };
    }),
}));

/** How long a settled card may stay open on chat.state before it is shown again. */
export const CONFIRM_MS = 15_000;

/** Only web links and the app's own pages open from a ref; anything else shows as its label. */
const canOpen = (url: string): boolean => /^https?:\/\//i.test(url) || appLinkPath(url) !== null;

export interface DeckEntry {
  chatId: string;
  card: DecisionView;
  /** Named on the card in a deck that spans chats (the Inbox). */
  chatName?: string;
}

export function ChatDecisionCards({
  chatId,
  decisions,
}: {
  chatId: string;
  decisions: DecisionView[] | undefined;
}): JSX.Element | null {
  const entries = useMemo(
    () => (decisions ?? []).map((card) => ({ chatId, card })),
    [chatId, decisions],
  );
  if (entries.length === 0) return null;
  return (
    <div className="decision-wrap">
      <DecisionDeck entries={entries} />
    </div>
  );
}

/** A tick or a note leaves a to-do card where it is: the host takes the card down once nothing is left on it. */
const leavesCard = (card: DecisionView, action: DecisionAction): boolean =>
  card.kind !== 'todo' || action.action === 'dismiss';

interface DecisionSettling {
  /** Cards settled from here, hidden at once; the host's chat.state then drops them for real. */
  settled: ReadonlySet<string>;
  errors: Record<string, string>;
  ticking: ReadonlySet<string>;
  settle(entry: DeckEntry, action: DecisionAction, onRestore?: () => void): Promise<void>;
}

/** Answering cards: each leaves the screen at once and comes back with the reason if it did not settle. */
export function useDecisionSettling(entries: readonly DeckEntry[]): DecisionSettling {
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ticking, setTicking] = useState<ReadonlySet<string>>(new Set());
  const liveIds = useRef<ReadonlySet<string>>(new Set());
  liveIds.current = new Set(entries.map((e) => e.card.id));

  useEffect(() => {
    // Forget optimistic hides once the server agrees the card is gone.
    const live = new Set(entries.map((e) => e.card.id));
    setSettled((s) =>
      Array.from(s).some((id) => !live.has(id))
        ? new Set(Array.from(s).filter((id) => live.has(id)))
        : s,
    );
  }, [entries]);

  const settleInPlace = async (
    { chatId, card }: DeckEntry,
    action: DecisionAction,
  ): Promise<void> => {
    if (action.item !== undefined) setTicking((t) => new Set(t).add(action.item!));
    try {
      await api.settleDecision(chatId, card.id, action);
      if (action.action === 'answer') useDecisionDraftStore.getState().clear(card.id);
    } catch (err) {
      if (action.item !== undefined) {
        setTicking((t) => new Set([...t].filter((id) => id !== action.item)));
      }
      setErrors((e) => ({ ...e, [card.id]: err instanceof Error ? err.message : String(err) }));
    }
  };

  const settle = async (
    entry: DeckEntry,
    action: DecisionAction,
    onRestore?: () => void,
  ): Promise<void> => {
    const { chatId, card } = entry;
    setErrors(({ [card.id]: _old, ...rest }) => rest);
    if (!leavesCard(card, action)) return settleInPlace(entry, action);
    setSettled((s) => new Set(s).add(card.id));
    const restore = (message: string): void => {
      setSettled((s) => {
        const next = new Set(s);
        next.delete(card.id);
        return next;
      });
      setErrors((e) => ({ ...e, [card.id]: message }));
      onRestore?.();
    };
    try {
      if (offerAccepted(card, action)) await acceptOffer(card.offer!);
      await api.settleDecision(chatId, card.id, action);
    } catch (err) {
      restore(err instanceof Error ? err.message : String(err));
      return;
    }
    // The server only forwards the answer; the host settles it and drops the card from
    // chat.state. A card still open after that has not been settled, so it comes back.
    setTimeout(() => {
      if (liveIds.current.has(card.id)) {
        restore('The host has not confirmed this answer. Try again.');
      } else {
        useDecisionDraftStore.getState().clear(card.id);
      }
    }, CONFIRM_MS);
  };

  return { settled, errors, ticking, settle };
}

export function DecisionDeck({ entries }: { entries: DeckEntry[] }): JSX.Element | null {
  const deciding = useDecisionSettling(entries);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const visible = entries.filter((e) => !deciding.settled.has(e.card.id));
  const found = visible.findIndex((e) => e.card.id === currentId);
  const index = found === -1 ? 0 : found;
  const entry = visible[index];

  // Answering or stepping from the keyboard keeps the keyboard on the deck: the next card takes focus.
  const wrap = useRef<HTMLDivElement>(null);
  const keepFocus = useRef(false);
  const shownId = entry?.card.id;
  useEffect(() => {
    if (!keepFocus.current) return;
    keepFocus.current = false;
    wrap.current?.querySelector<HTMLElement>('.decision')?.focus();
  }, [shownId]);
  // A card that has just arrived takes the cursor, so its keys work at once, unless the user is
  // typing somewhere: only an empty field (the composer, usually) or nothing at all gives it up.
  const seen = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ids = entries.map((e) => e.card.id);
    const arrived = ids.some((id) => !seen.current.has(id));
    seen.current = new Set(ids);
    if (!arrived || !shownId) return;
    const active = document.activeElement;
    const idle =
      active === null ||
      active === document.body ||
      ((active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) &&
        active.value === '' &&
        !wrap.current?.contains(active));
    if (idle) wrap.current?.querySelector<HTMLElement>('.decision')?.focus();
  }, [entries, shownId]);
  const noteFocus = (): void => {
    keepFocus.current = wrap.current?.contains(document.activeElement) ?? false;
  };

  if (!entry) return null;

  const go = (i: number): void => {
    noteFocus();
    setCurrentId(visible[i]?.card.id ?? null);
  };

  const settle = (action: DecisionAction): void => {
    if (leavesCard(entry.card, action)) {
      noteFocus();
      setCurrentId(visible[index + 1]?.card.id ?? visible[index - 1]?.card.id ?? null);
    }
    void deciding.settle(entry, action, () => setCurrentId(entry.card.id));
  };

  return (
    <div ref={wrap} className="dc-deck">
      <DecisionCard
        key={entry.card.id}
        entry={entry}
        position={{ index, count: visible.length }}
        onPrev={() => go(index - 1)}
        onNext={() => go(index + 1)}
        onSettle={settle}
        ticking={deciding.ticking}
        error={deciding.errors[entry.card.id]}
      />
    </div>
  );
}

function RefChip({
  chatId,
  r,
}: {
  chatId: string;
  r: NonNullable<DecisionView['refs']>[number];
}): JSX.Element {
  if (r.url !== undefined && !canOpen(r.url)) {
    return (
      <span className="chip dc-ref" data-testid="decision-ref">
        <Link2 size={14} aria-hidden />
        {r.label}
      </span>
    );
  }
  if (r.url !== undefined) {
    return (
      <ContentLink
        className="chip dc-ref"
        data-testid="decision-ref"
        href={r.url}
        target="_blank"
        rel="noreferrer"
      >
        <Link2 size={14} aria-hidden />
        {r.label}
      </ContentLink>
    );
  }
  if (r.pad !== undefined) {
    return (
      <OpenableLink
        className="chip dc-ref"
        data-testid="decision-ref"
        opens={{ kind: 'pad', padId: r.pad }}
        intent="add"
      >
        <PanelsTopLeft size={14} aria-hidden />
        {r.label}
      </OpenableLink>
    );
  }
  const path = r.path;
  if (path === undefined) {
    return (
      <span className="chip dc-ref" data-testid="decision-ref">
        <FileText size={14} aria-hidden />
        {r.label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="chip dc-ref"
      data-testid="decision-ref"
      onClick={() => openChatFile(chatId, path)}
    >
      <FileText size={14} aria-hidden />
      {r.label}
    </button>
  );
}

/** A Pad named on a card shows as its preview; it opens in a tab like any Pad link. */
function PadPreview({ padId, label }: { padId: string; label: string }): JSX.Element {
  const { pad, error } = usePad(padId);
  if (pad === undefined && error !== null) {
    // The Pad could not be read (deleted, or another chat's): the chip still opens it and says why.
    return (
      <OpenableLink
        className="chip dc-ref"
        data-testid="decision-ref"
        title={error}
        opens={{ kind: 'pad', padId }}
        intent="add"
      >
        <PanelsTopLeft size={14} aria-hidden />
        {label}
        <span className="dc-ref-problem" data-testid="decision-pad-error">
          Preview failed
        </span>
      </OpenableLink>
    );
  }
  const thumb = pad?.thumbUrl ?? null;
  return (
    <OpenableLink
      className={thumb ? 'dc-pad' : 'chip dc-ref'}
      data-testid={thumb ? 'decision-pad' : 'decision-ref'}
      opens={{ kind: 'pad', padId }}
      intent="add"
    >
      {thumb ? <img src={serverUrl(thumb)} alt="" /> : null}
      <span className="dc-pad-name">
        <PanelsTopLeft size={14} aria-hidden />
        {label}
      </span>
    </OpenableLink>
  );
}

const isTyping = (t: EventTarget): boolean =>
  t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement;

export function DecisionCard({
  entry,
  position,
  listed,
  onPrev,
  onNext,
  onSettle,
  ticking,
  error,
}: {
  entry: DeckEntry;
  /** Where the card stands among those it steps through; absent when all are on screen. */
  position?: { index: number; count: number } | undefined;
  /** In the Inbox: the head is the chat it came from and how long ago, as on the other cards there. */
  listed?: { when: string };
  onPrev?(): void;
  onNext?(): void;
  onSettle(a: DecisionAction): void;
  ticking: ReadonlySet<string>;
  error: string | undefined;
}): JSX.Element {
  const { card, chatId } = entry;
  const saved = useDecisionDraftStore((s) => s.drafts[card.id]);
  const setDraft = useDecisionDraftStore((s) => s.set);
  const note = saved?.note ?? '';
  const picks = saved?.picks ?? [];
  const draftText = saved?.draft ?? card.draft?.text;
  const draftEdited = card.draft !== undefined && draftText !== card.draft.text;
  // An emptied draft cannot be approved: it would silently send the original.
  const draftEmpty = card.draft !== undefined && (draftText ?? '').trim() === '';
  const [editing, setEditing] = useState(draftEdited);
  const [lightbox, setLightbox] = useState<number | null>(null);

  const extras = (): Pick<DecisionAction, 'note' | 'draft'> => ({
    ...(note.trim() !== '' ? { note: note.trim() } : {}),
    ...(draftEdited && draftText !== undefined ? { draft: draftText } : {}),
  });
  const answer = (a: Omit<DecisionAction, 'action' | 'note' | 'draft'>): void =>
    onSettle({ action: 'answer', ...a, ...extras() });

  const isText = card.kind === 'text';
  const isMulti = card.kind === 'choice' && card.multi === true;
  const isAnswer = card.kind === 'answer';
  // What the note row's button sends: the typed answer, the picks with the note, or the note alone.
  const sendAction: DecisionAction | null = isText
    ? { action: 'answer', text: note, ...(draftEdited && draftText ? { draft: draftText } : {}) }
    : isMulti
      ? { action: 'answer', picks, ...extras() }
      : isAnswer
        ? null
        : { action: 'answer', ...extras() };
  const canSend =
    sendAction !== null && !draftEmpty && decisionAnswerProblem(card, sendAction) === null;
  const send = (): void => {
    if (sendAction && canSend) onSettle(sendAction);
  };
  const sendLabel = isText || isMulti ? 'Send' : 'Send note';

  const label = 'Needs you';
  const known = ['yesno', 'choice', 'text', 'answer', 'todo'].includes(card.kind);
  const choices = card.kind === 'yesno' ? decisionLabels(card) : (card.options ?? []);
  const pick = (i: number): void => {
    const o = choices[i];
    if (o === undefined || draftEmpty) return;
    if (isMulti)
      setDraft(card.id, {
        picks: picks.includes(o) ? picks.filter((p) => p !== o) : [...picks, o],
      });
    else answer({ picks: [o] });
  };

  const gotIt = (): void =>
    onSettle({ action: 'answer', ...(note.trim() !== '' ? { note: note.trim() } : {}) });
  // Enter's action: the note row's send, or "Got it" on an answer card.
  const enter = (): void => (isAnswer ? gotIt() : send());

  const self = useRef<HTMLDivElement>(null);
  // ← / → walk the answer buttons (options, Nothing to add, Send, Got it); Enter presses the
  // one with focus. From the card itself → lands on the first and ← on the last.
  const moveAcross = (step: 1 | -1, from: Element | null): boolean => {
    const buttons = Array.from(
      self.current?.querySelectorAll<HTMLButtonElement>('.dc-foot button:not(:disabled)') ?? [],
    );
    if (buttons.length === 0) return false;
    const at = buttons.indexOf(from as HTMLButtonElement);
    const next =
      at === -1
        ? step === 1
          ? 0
          : buttons.length - 1
        : Math.min(buttons.length - 1, Math.max(0, at + step));
    buttons[next]!.focus();
    return true;
  };

  // The card's own keys, once nothing is being typed. True when the key was used.
  const cardKey = (key: string, shift: boolean, from: Element | null): boolean => {
    if (shift) {
      // ⇧← / ⇧→ step the cards.
      if (!position) return false;
      if (key === 'ArrowLeft' && position.index > 0) onPrev?.();
      else if (key === 'ArrowRight' && position.index < position.count - 1) onNext?.();
      else return false;
      return true;
    }
    if (key === 'ArrowLeft') return moveAcross(-1, from);
    if (key === 'ArrowRight') return moveAcross(1, from);
    if (key === 'Escape') onSettle({ action: 'dismiss' });
    else if (/^[1-9]$/.test(key) && (card.kind === 'yesno' || card.kind === 'choice'))
      pick(Number(key) - 1);
    else if (key === 'Enter') enter();
    else return false;
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (lightbox !== null || e.metaKey || e.ctrlKey || e.altKey) {
      // ⌘↵ / Ctrl↵ still send from the note, as everywhere else in Patch.
      if (isSubmitChord(e) && isTyping(e.target)) {
        e.preventDefault();
        enter();
      }
      return;
    }
    if (isTyping(e.target)) {
      // An IME's Enter and Esc pick or cancel a candidate; they never send or leave the field.
      if (e.nativeEvent.isComposing) return;
      const t = e.target as HTMLElement;
      if (isPlainEnter(e) && !e.shiftKey && t.classList.contains('dc-note')) {
        e.preventDefault();
        enter();
      } else if (e.key === 'Escape') {
        // Leaving the field first, so Esc while typing never throws the card away.
        e.preventDefault();
        (e.currentTarget as HTMLElement).focus();
      }
      return;
    }
    // Enter on a button inside the card presses that button, not the card's send.
    if (e.key === 'Enter' && e.target !== e.currentTarget) return;
    const arrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
    if (e.shiftKey && !arrow) return;
    if (cardKey(e.key, e.shiftKey, e.target as Element)) e.preventDefault();
  };

  // With nothing focused, the card's keys reach it anyway, as long as it is the only card on
  // screen and no dialog is open. Focus in a field (the composer) keeps its keys to itself.
  const cardKeyRef = useRef(cardKey);
  cardKeyRef.current = cardKey;
  const lightboxOpen = lightbox !== null;
  useEffect(() => {
    if (lightboxOpen) return;
    const onWindowKey = (e: globalThis.KeyboardEvent): void => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const arrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      if (e.shiftKey && !arrow) return;
      if (e.isComposing) return;
      if (e.target !== document.body) return;
      if (document.querySelectorAll('.decision').length !== 1) return;
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      // Focus first, so the deck hands focus on to whichever card comes next.
      self.current?.focus();
      if (cardKeyRef.current(e.key, e.shiftKey, self.current)) e.preventDefault();
      else self.current?.blur();
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, [lightboxOpen]);

  const noteRow = (
    <div className="dc-note-row">
      <textarea
        className="dc-note"
        rows={1}
        data-testid="decision-note"
        aria-label={isText ? 'Your answer' : isAnswer ? 'Reply' : 'Note'}
        placeholder={isText ? 'Your answer' : isAnswer ? 'Reply (optional)' : 'Add a note'}
        value={note}
        onChange={(e) => setDraft(card.id, { note: e.target.value })}
      />
      {isText ? (
        <button
          type="button"
          className="dc-skip"
          data-testid="decision-nothing"
          onClick={() => onSettle({ action: 'answer', text: DECISION_NOTHING_TO_ADD })}
        >
          {DECISION_NOTHING_TO_ADD}
        </button>
      ) : null}
      {sendAction ? (
        <button
          type="button"
          className="dc-send"
          data-testid="decision-send"
          disabled={!canSend}
          onClick={send}
        >
          {sendLabel}
          <span className="btn-chord" aria-hidden="true">
            ↵
          </span>
        </button>
      ) : null}
    </div>
  );

  return (
    <div
      className={listed ? 'decision inbox-card' : 'decision'}
      role="group"
      aria-label={label}
      tabIndex={-1}
      ref={self}
      data-testid="decision-card"
      data-kind={card.kind}
      onKeyDown={onKeyDown}
    >
      {listed ? (
        <header className="inbox-card-head">
          <h2 className="inbox-title" data-testid="inbox-title">
            {entry.chatName}
          </h2>
          <span className="inbox-when">{listed.when}</span>
          <button
            type="button"
            className="icon-btn"
            data-testid="decision-dismiss"
            aria-label="Dismiss"
            title="Dismiss (Esc)"
            onClick={() => onSettle({ action: 'dismiss' })}
          >
            <X size={16} aria-hidden />
          </button>
          <button
            type="button"
            className="icon-btn"
            data-testid="inbox-open"
            aria-label="Open chat"
            title="Open chat"
            onClick={() => openRef({ kind: 'chat', chatId }, 'beside')}
          >
            <ArrowUpRight size={16} aria-hidden />
          </button>
        </header>
      ) : (
        <div className="dc-head">
          <span>{label}</span>
          <span className="dc-pos" data-testid="decision-position">
            {position ? `${position.index + 1} of ${position.count}` : null}
          </span>
          <button
            type="button"
            className="dc-dismiss"
            data-testid="decision-dismiss"
            title="Agent receives no response (Esc)"
            onClick={() => onSettle({ action: 'dismiss' })}
          >
            Dismiss
          </button>
          <button
            type="button"
            className="icon-btn dc-icon"
            aria-label="Previous decision"
            data-testid="decision-prev"
            disabled={!position || position.index === 0}
            onClick={onPrev}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
          <button
            type="button"
            className="icon-btn dc-icon"
            aria-label="Next decision"
            data-testid="decision-next"
            disabled={!position || position.index >= position.count - 1}
            onClick={onNext}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}
      <div className="dc-body">
        <h3 className="dc-title" data-testid="decision-title">
          {card.title}
        </h3>
        {card.context ? (
          <div className="dc-context" data-testid="decision-context">
            <Markdown content={card.context} />
          </div>
        ) : null}
        {card.images?.length ? (
          <div className="dc-images">
            {card.images.map((img, i) => (
              <button
                key={img.url}
                type="button"
                className="dc-thumb"
                data-testid="decision-image"
                aria-label={`Open image ${i + 1}: ${img.name}`}
                onClick={() => setLightbox(i)}
              >
                <ServerFile address={img.url}>
                  {(src) => <img src={src} alt={img.name} />}
                </ServerFile>
              </button>
            ))}
          </div>
        ) : null}
        {card.refs
          ?.filter((r) => r.pad !== undefined)
          .map((r, i) => (
            <PadPreview key={`pad-${i}`} padId={r.pad!} label={r.label} />
          ))}
        {card.refs?.some((r) => r.pad === undefined) ? (
          <div className="dc-refs">
            {card.refs
              .filter((r) => r.pad === undefined)
              .map((r, i) => (
                <RefChip key={`${r.label}-${i}`} chatId={chatId} r={r} />
              ))}
          </div>
        ) : null}
        {card.items ? (
          <TodoItems
            items={card.items}
            ticking={ticking}
            onTick={(item) => onSettle({ action: 'tick', item })}
          />
        ) : null}
        {card.draft ? (
          <div className={`dc-draft${editing ? ' editing' : ''}`} data-testid="decision-draft">
            <div className="dc-draft-head">
              <span>{card.draft.label}</span>
              {draftEdited ? (
                <span className="dc-edited" data-testid="decision-draft-edited">
                  Edited
                </span>
              ) : null}
              {!editing ? (
                <button
                  type="button"
                  className="icon-btn dc-icon"
                  aria-label="Edit draft"
                  title="Edit"
                  data-testid="decision-draft-edit"
                  onClick={() => setEditing(true)}
                >
                  <Pencil size={14} aria-hidden />
                </button>
              ) : null}
            </div>
            {editing ? (
              <textarea
                className="dc-draft-input"
                data-testid="decision-draft-input"
                aria-label={card.draft.label}
                autoFocus
                value={draftText}
                onChange={(e) => setDraft(card.id, { draft: e.target.value })}
              />
            ) : (
              <div className="dc-draft-text">{draftText}</div>
            )}
          </div>
        ) : null}
      </div>
      <div className={`dc-foot${isText ? '' : ' stacked'}`}>
        {error ? (
          <p className="dc-error" role="alert" data-testid="decision-error">
            {error}
          </p>
        ) : null}
        {draftEmpty ? (
          <p className="dc-error" role="alert" data-testid="decision-draft-empty">
            The draft is empty.
          </p>
        ) : null}
        {!known ? (
          <p className="dc-error" role="alert">
            This card needs a newer version of Patch.
          </p>
        ) : card.kind === 'yesno' ? (
          <>
            {noteRow}
            <div className="dc-verdict">
              {choices.map((l, i) => (
                <button
                  key={l}
                  type="button"
                  className={i === 0 ? 'yes' : 'no'}
                  data-testid={i === 0 ? 'decision-yes' : 'decision-no'}
                  disabled={draftEmpty}
                  onClick={() => pick(i)}
                >
                  {i === 0 ? <Check size={16} aria-hidden /> : <X size={16} aria-hidden />}
                  {l}
                  <span className="btn-chord" aria-hidden="true">
                    {i + 1}
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : isAnswer ? (
          <>
            {noteRow}
            <div className="dc-verdict">
              <button type="button" className="yes" data-testid="decision-got-it" onClick={gotIt}>
                <Check size={16} aria-hidden />
                Got it
                <span className="btn-chord" aria-hidden="true">
                  ↵
                </span>
              </button>
            </div>
          </>
        ) : card.kind === 'choice' ? (
          <>
            <div className="dc-options" role={isMulti ? 'group' : undefined}>
              {choices.map((o, i) => {
                const on = picks.includes(o);
                return (
                  <button
                    key={o}
                    type="button"
                    className={`dc-option${isMulti ? ' multi' : ''}${on ? ' on' : ''}`}
                    data-testid="decision-option"
                    disabled={draftEmpty && !isMulti}
                    {...(isMulti ? { role: 'checkbox', 'aria-checked': on } : {})}
                    onClick={() => pick(i)}
                  >
                    {isMulti ? (
                      <span className="dc-tick" aria-hidden>
                        {on ? <Check size={12} /> : null}
                      </span>
                    ) : null}
                    {o}
                    {i < 9 ? (
                      <span className="btn-chord" aria-hidden="true">
                        {i + 1}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {noteRow}
          </>
        ) : (
          noteRow
        )}
      </div>
      {lightbox !== null && card.images?.[lightbox] ? (
        <ImageLightbox
          url={card.images[lightbox].url}
          alt={card.images[lightbox].name}
          onClose={() => setLightbox(null)}
          gallery={{
            index: lightbox,
            count: card.images.length,
            onStep: (d) => setLightbox((i) => (i === null ? null : i + d)),
          }}
        />
      ) : null}
    </div>
  );
}
