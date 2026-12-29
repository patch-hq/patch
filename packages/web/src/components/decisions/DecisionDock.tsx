// The dock (spec/14 § Decision cards): a chat's open cards, folded to one line or open as one card, at the foot of the
// transcript. It is the one place in the chat that says a card is waiting. Typing is the composer's: the dock presses
// its answers through `answerer`.

import type { JSX, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ListX,
  MoreHorizontal,
  X,
} from 'lucide-react';
import { decisionAnswer, type DecisionAction, type DecisionView } from '@patch/wire';
import { useComposerDraftStore, useDeckStore } from '@patch/client';
import { ContextMenu, useContextMenu } from '../ContextMenu.js';
import { MenuButton } from '../MenuButton.js';
import { DecisionAnswers, type AnswerActions } from './DecisionAnswers.js';
import { DecisionBody, useDraftText } from './DecisionBody.js';
import { acceptingOffer, dismissAll, settleCard } from './decisionActions.js';
import { useDeckView, type Answerer } from './deckView.js';
import { useDecisionKeys } from './useDecisionKeys.js';

const deck = (): ReturnType<typeof useDeckStore.getState> => useDeckStore.getState();

/** What the stream keeps clear above the dock, so a message scrolled into view is not touching it. */
const DOCK_GAP = 24;

function FoldedLine({
  card,
  count,
  onOpen,
}: {
  card: DecisionView;
  count: number;
  onOpen(fromKeyboard: boolean): void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="dc-fold"
      data-testid="decision-fold"
      aria-expanded={false}
      aria-label={`${card.title}, ${count} ${count === 1 ? 'decision' : 'decisions'} open`}
      onClick={(e) => onOpen(e.detail === 0)}
    >
      <span className="dc-dot" aria-hidden />
      <span className="dc-fold-title">{card.title}</span>
      {count > 1 ? <span className="dc-pos">{count}</span> : null}
      <ChevronUp size={16} aria-hidden />
    </button>
  );
}

/** `2 of 5`, opening a list of every card so any one is a pick away. */
function DeckPosition({
  chatId,
  shown,
  at,
}: {
  chatId: string;
  shown: readonly DecisionView[];
  at: number;
}): JSX.Element {
  const position = `${at + 1} of ${shown.length}`;
  return (
    <MenuButton
      className="dc-pos"
      triggerProps={{
        className: 'dc-pos-trigger',
        'data-testid': 'decision-position',
        'aria-label': `Decision ${position}, go to another`,
      }}
      popup="listbox"
      popupClassName="dc-jump"
      popupTestId="decision-jump"
      popupLabel="Go to decision"
      maxHeight={360}
      trigger={
        <>
          {position}
          <ChevronDown size={14} aria-hidden />
        </>
      }
    >
      {(close) =>
        shown.map((c, i) => (
          <button
            key={c.id}
            type="button"
            role="option"
            aria-selected={i === at}
            className={`menu-item dc-jump-option${i === at ? ' selected' : ''}`}
            data-testid="decision-jump-option"
            onClick={() => {
              close();
              deck().openCard(chatId, c.id);
            }}
          >
            <span className="dc-jump-num">{i + 1}</span>
            <span className="dc-jump-title">{c.title}</span>
          </button>
        ))
      }
    </MenuButton>
  );
}

function OpenCard({
  chatId,
  card,
  shown,
  answerer,
  focusOnOpen,
}: {
  chatId: string;
  card: DecisionView;
  shown: readonly DecisionView[];
  answerer: RefObject<Answerer | null>;
  focusOnOpen: boolean;
}): JSX.Element {
  const self = useRef<HTMLDivElement>(null);
  const menu = useContextMenu();
  const [ticking, setTicking] = useState<ReadonlySet<string>>(new Set());
  const words = useComposerDraftStore((s) => (s.drafts[chatId] ?? '').trim() !== '');
  const draftText = useDraftText(chatId, card);
  const blocked =
    card.draft !== undefined && (draftText ?? '').trim() === '' ? 'The draft is empty.' : null;
  const at = shown.findIndex((c) => c.id === card.id);
  const keys = useDecisionKeys(self, {
    step: (by) => deck().step(chatId, shown, by),
    fold: () => deck().fold(chatId),
  });
  useEffect(() => {
    if (focusOnOpen) self.current?.focus();
  }, [focusOnOpen]);

  const settle = (action: DecisionAction): void => {
    void settleCard(chatId, card, action).then((ok) => {
      if (!ok && action.action === 'tick')
        setTicking((t) => new Set([...t].filter((i) => i !== action.item)));
    });
  };
  const actions: AnswerActions = {
    settle,
    answer(picks) {
      const asked = picks === undefined ? null : decisionAnswer(card, { text: '', picks });
      void (asked?.ok ? acceptingOffer(card, asked.action) : Promise.resolve(true)).then((ok) => {
        if (ok) answerer.current?.send(card.id, picks);
      });
    },
  };

  return (
    <div
      ref={self}
      className="dc-card"
      role="group"
      aria-label="Decision"
      tabIndex={-1}
      data-testid="decision-card"
      data-kind={card.kind}
      onKeyDown={keys.onKeyDown}
    >
      <div className="dc-head">
        {shown.length > 1 ? (
          <>
            <button
              type="button"
              className="icon-btn dc-icon"
              aria-label="Previous decision"
              data-testid="decision-prev"
              disabled={at <= 0}
              onClick={() => deck().step(chatId, shown, -1)}
            >
              <ChevronLeft size={16} aria-hidden />
            </button>
            <DeckPosition chatId={chatId} shown={shown} at={at} />
            <button
              type="button"
              className="icon-btn dc-icon"
              aria-label="Next decision"
              data-testid="decision-next"
              disabled={at >= shown.length - 1}
              onClick={() => deck().step(chatId, shown, 1)}
            >
              <ChevronRight size={16} aria-hidden />
            </button>
          </>
        ) : null}
        <span className="dc-spacer" />
        <button
          type="button"
          className="icon-btn dc-icon"
          aria-label="More"
          aria-haspopup="menu"
          data-testid="decision-more"
          onClick={menu.openAt}
        >
          <MoreHorizontal size={16} aria-hidden />
        </button>
        <button
          type="button"
          className="icon-btn dc-icon"
          aria-label="Fold"
          title="Fold (Esc)"
          data-testid="decision-close"
          onClick={() => deck().fold(chatId)}
        >
          <ChevronDown size={16} aria-hidden />
        </button>
      </div>
      <DecisionBody
        chatId={chatId}
        card={card}
        ticking={ticking}
        onTick={(item) => {
          setTicking((t) => new Set(t).add(item));
          settle({ action: 'tick', item });
        }}
      />
      <DecisionAnswers
        chatId={chatId}
        card={card}
        words={words}
        blocked={blocked}
        actions={actions}
      />
      <ContextMenu
        anchor={menu.anchor}
        onClose={menu.close}
        label="Decision actions"
        testId="decision-menu"
        items={[
          {
            id: 'dismiss',
            label: 'Dismiss (the agent receives no response)',
            icon: <X size={14} aria-hidden />,
            danger: true,
            run: () => settle({ action: 'dismiss' }),
          },
          ...(shown.length > 1
            ? [
                {
                  id: 'dismiss-all',
                  label: 'Dismiss all',
                  icon: <ListX size={14} aria-hidden />,
                  danger: true,
                  run: () => void dismissAll(chatId, shown),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}

export function DecisionDock({
  chatId,
  answerer,
}: {
  chatId: string;
  answerer: RefObject<Answerer | null>;
}): JSX.Element | null {
  const { shown, card, open } = useDeckView(chatId);
  const focusOnOpen = useRef(false);
  const dock = useRef<HTMLDivElement>(null);
  // The transcript keeps what the dock covers clear when it scrolls to a message.
  useEffect(() => {
    const el = dock.current;
    const stream = el?.closest<HTMLElement>('.chat-stream');
    if (!el || !stream) return;
    const note = new ResizeObserver(() =>
      stream.style.setProperty('--dock-h', `${el.offsetHeight + DOCK_GAP}px`),
    );
    note.observe(el);
    return () => {
      note.disconnect();
      stream.style.removeProperty('--dock-h');
    };
  }, [card === undefined]);
  if (card === undefined) return null;
  return (
    <div ref={dock} className="dc-dock" data-testid="decision-dock">
      {open ? (
        <OpenCard
          key={card.id}
          chatId={chatId}
          card={card}
          shown={shown}
          answerer={answerer}
          focusOnOpen={focusOnOpen.current}
        />
      ) : (
        <FoldedLine
          card={card}
          count={shown.length}
          onOpen={(fromKeyboard) => {
            focusOnOpen.current = fromKeyboard;
            deck().openCard(chatId, card.id);
          }}
        />
      )}
    </div>
  );
}
