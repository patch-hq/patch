// Decision cards (spec/14 § Decision cards): the cards an agent posted with `patch_decide`, pinned
// on the composer one at a time so they cannot scroll away. The note (and any draft edit) is typed
// first; one tap on a yes/no button or a single-choice row answers with it. Multi-choice and text
// cards answer with Send. Settling a card steps to the next.

import type { JSX } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import {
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
  decisionAnswerProblem,
  decisionLabels,
  type DecisionAction,
  type DecisionView,
} from '@patch/wire';
import { api } from '../api/rest.js';
import { Markdown } from './Markdown.js';
import { ImageLightbox } from './ImageLightbox.js';
import { OpenableLink } from './OpenableLink.js';
import { serverUrl } from '../lib/serverOrigin.js';
import { isSubmitChord } from '../lib/submitChord.js';
import { shortcutLabel } from '../lib/shortcuts.js';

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

/** Only web links open from a ref; anything else from an older host shows as its label. */
const isWebLink = (url: string): boolean => /^https?:\/\//i.test(url);

export interface DeckEntry {
  chatId: string;
  card: DecisionView;
  /** Named on the card in a deck that spans chats (the Waiting view). */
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

export function DecisionDeck({ entries }: { entries: DeckEntry[] }): JSX.Element | null {
  // Cards settled from here are hidden at once; the host's chat.state then drops them for real.
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [currentId, setCurrentId] = useState<string | null>(null);
  const visible = entries.filter((e) => !settled.has(e.card.id));
  const found = visible.findIndex((e) => e.card.id === currentId);
  const index = found === -1 ? 0 : found;
  const entry = visible[index];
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

  if (!entry) return null;

  const go = (i: number): void => setCurrentId(visible[i]?.card.id ?? null);

  const settle = async (action: DecisionAction): Promise<void> => {
    const { chatId, card } = entry;
    setErrors(({ [card.id]: _old, ...rest }) => rest);
    setSettled((s) => new Set(s).add(card.id));
    setCurrentId(visible[index + 1]?.card.id ?? visible[index - 1]?.card.id ?? null);
    const restore = (message: string): void => {
      setSettled((s) => {
        const next = new Set(s);
        next.delete(card.id);
        return next;
      });
      setCurrentId(card.id);
      setErrors((e) => ({ ...e, [card.id]: message }));
    };
    try {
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

  return (
    <DecisionCard
      key={entry.card.id}
      entry={entry}
      position={{ index, count: visible.length }}
      onPrev={() => go(index - 1)}
      onNext={() => go(index + 1)}
      onSettle={(a) => void settle(a)}
      error={errors[entry.card.id]}
    />
  );
}

function RefChip({
  chatId,
  r,
}: {
  chatId: string;
  r: NonNullable<DecisionView['refs']>[number];
}): JSX.Element {
  if (r.url !== undefined && !isWebLink(r.url)) {
    return (
      <span className="dc-ref" data-testid="decision-ref">
        <Link2 size={14} aria-hidden />
        {r.label}
      </span>
    );
  }
  if (r.url !== undefined) {
    return (
      <a
        className="dc-ref"
        data-testid="decision-ref"
        href={r.url}
        target="_blank"
        rel="noreferrer"
      >
        <Link2 size={14} aria-hidden />
        {r.label}
      </a>
    );
  }
  if (r.pad !== undefined) {
    return (
      <OpenableLink
        className="dc-ref"
        data-testid="decision-ref"
        opens={{ kind: 'pad', padId: r.pad }}
      >
        <PanelsTopLeft size={14} aria-hidden />
        {r.label}
      </OpenableLink>
    );
  }
  return (
    <OpenableLink
      className="dc-ref"
      data-testid="decision-ref"
      opens={{ kind: 'file', chatId, path: r.path ?? '' }}
    >
      <FileText size={14} aria-hidden />
      {r.label}
    </OpenableLink>
  );
}

function DecisionCard({
  entry,
  position,
  onPrev,
  onNext,
  onSettle,
  error,
}: {
  entry: DeckEntry;
  position: { index: number; count: number };
  onPrev(): void;
  onNext(): void;
  onSettle(a: DecisionAction): void;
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
  const [lightbox, setLightbox] = useState<string | null>(null);

  const extras = (): Pick<DecisionAction, 'note' | 'draft'> => ({
    ...(note.trim() !== '' ? { note: note.trim() } : {}),
    ...(draftEdited && draftText !== undefined ? { draft: draftText } : {}),
  });
  const answer = (a: Omit<DecisionAction, 'action' | 'note' | 'draft'>): void =>
    onSettle({ action: 'answer', ...a, ...extras() });

  const isText = card.kind === 'text';
  const isMulti = card.kind === 'choice' && card.multi === true;
  const sendAction: DecisionAction | null = isText
    ? { action: 'answer', text: note, ...(draftEdited && draftText ? { draft: draftText } : {}) }
    : isMulti
      ? { action: 'answer', picks, ...extras() }
      : null;
  const canSend =
    sendAction !== null && !draftEmpty && decisionAnswerProblem(card, sendAction) === null;
  const send = (): void => {
    if (sendAction && canSend) onSettle(sendAction);
  };

  const label = card.kind === 'answer' ? 'Answer' : 'Decision';
  const known = ['yesno', 'choice', 'text', 'answer'].includes(card.kind);

  return (
    <div
      className="decision"
      role="group"
      aria-label={label}
      data-testid="decision-card"
      data-kind={card.kind}
    >
      <div className="dc-head">
        <span>{label}</span>
        <span className="dc-pos" data-testid="decision-position">
          {position.index + 1} of {position.count}
        </span>
        <button
          type="button"
          className="dc-dismiss"
          data-testid="decision-dismiss"
          title="Dismiss this card without replying"
          onClick={() => onSettle({ action: 'dismiss' })}
        >
          Dismiss this one
        </button>
        <button
          type="button"
          className="dc-icon"
          aria-label="Previous decision"
          data-testid="decision-prev"
          disabled={position.index === 0}
          onClick={onPrev}
        >
          <ChevronLeft size={16} aria-hidden />
        </button>
        <button
          type="button"
          className="dc-icon"
          aria-label="Next decision"
          data-testid="decision-next"
          disabled={position.index >= position.count - 1}
          onClick={onNext}
        >
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>
      <div className="dc-body">
        {entry.chatName !== undefined ? (
          <OpenableLink
            className="dc-chat"
            data-testid="decision-chat"
            opens={{ kind: 'chat', chatId }}
          >
            {entry.chatName}
          </OpenableLink>
        ) : null}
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
                onClick={() => setLightbox(img.url)}
              >
                <img src={serverUrl(img.url)} alt={img.name} />
              </button>
            ))}
          </div>
        ) : null}
        {card.refs?.length ? (
          <div className="dc-refs">
            {card.refs.map((r, i) => (
              <RefChip key={`${r.label}-${i}`} chatId={chatId} r={r} />
            ))}
          </div>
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
                  className="dc-icon"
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
        <textarea
          className="dc-note"
          rows={1}
          data-testid="decision-note"
          aria-label={isText ? 'Your answer' : card.kind === 'answer' ? 'Reply' : 'Note'}
          placeholder={
            isText
              ? 'Your answer'
              : card.kind === 'answer'
                ? 'Reply (optional)'
                : 'Add a note (optional)'
          }
          value={note}
          onChange={(e) => setDraft(card.id, { note: e.target.value })}
          onKeyDown={(e) => {
            if (isSubmitChord(e) && sendAction) {
              e.preventDefault();
              send();
            }
          }}
        />
        {!known ? (
          <p className="dc-error" role="alert">
            This card needs a newer version of Patch.
          </p>
        ) : card.kind === 'yesno' ? (
          <div className="dc-verdict">
            {decisionLabels(card).map((l, i) => (
              <button
                key={l}
                type="button"
                className={i === 0 ? 'yes' : 'no'}
                data-testid={i === 0 ? 'decision-yes' : 'decision-no'}
                disabled={draftEmpty}
                onClick={() => answer({ picks: [l] })}
              >
                {i === 0 ? <Check size={16} aria-hidden /> : <X size={16} aria-hidden />}
                {l}
              </button>
            ))}
          </div>
        ) : card.kind === 'answer' ? (
          <div className="dc-verdict">
            <button
              type="button"
              className="yes"
              data-testid="decision-got-it"
              onClick={() =>
                onSettle({ action: 'answer', ...(note.trim() !== '' ? { note: note.trim() } : {}) })
              }
            >
              <Check size={16} aria-hidden />
              Got it
            </button>
          </div>
        ) : card.kind === 'choice' ? (
          <div className="dc-options" role={isMulti ? 'group' : undefined}>
            {(card.options ?? []).map((o) => {
              const on = picks.includes(o);
              return (
                <button
                  key={o}
                  type="button"
                  className={`dc-option${isMulti ? ' multi' : ''}${on ? ' on' : ''}`}
                  data-testid="decision-option"
                  disabled={draftEmpty && !isMulti}
                  {...(isMulti ? { role: 'checkbox', 'aria-checked': on } : {})}
                  onClick={() =>
                    isMulti
                      ? setDraft(card.id, {
                          picks: on ? picks.filter((p) => p !== o) : [...picks, o],
                        })
                      : answer({ picks: [o] })
                  }
                >
                  {isMulti ? (
                    <span className="dc-tick" aria-hidden>
                      {on ? <Check size={12} /> : null}
                    </span>
                  ) : null}
                  {o}
                </button>
              );
            })}
          </div>
        ) : null}
        {sendAction ? (
          <button
            type="button"
            className="dc-send"
            data-testid="decision-send"
            disabled={!canSend}
            onClick={send}
          >
            Send
            <span className="btn-chord" aria-hidden="true">
              {shortcutLabel('⌘↵')}
            </span>
          </button>
        ) : null}
      </div>
      {lightbox ? (
        <ImageLightbox
          url={serverUrl(lightbox)}
          alt={card.title}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}
