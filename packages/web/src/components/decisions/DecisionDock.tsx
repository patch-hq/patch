// The dock (spec/14 § Requests, § Decision cards): what waits on a person in a chat, folded to one line or open as one
// card, at the foot of the transcript. It is the one place in the chat that says something is waiting. Requests come
// first, since the agent is paused on them. Typing is the composer's: the dock presses its answers through `answerer`.

import type { JSX, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ListX, MoreHorizontal, SlidersHorizontal, X } from 'lucide-react';
import { decisionAnswer, type DecisionAction, type DecisionView } from '@patch/wire';
import {
  cardShown,
  dockKey,
  useComposerDraftStore,
  useDeckStore,
  useDock,
  type DockItem,
  type Answerer,
} from '@patch/client';
import { openPath } from '../../lib/open.js';
import { ContextMenu, useContextMenu } from '../ContextMenu.js';
import { MenuButton } from '../MenuButton.js';
import { DecisionAnswers, type AnswerActions } from './DecisionAnswers.js';
import { DecisionBody, useDraftText } from './DecisionBody.js';
import { acceptingOffer, dismissAll, settleCard } from './decisionActions.js';
import { RequestAnswers, RequestBody } from './RequestCard.js';
import { useDecisionKeys } from './useDecisionKeys.js';

const deck = (): ReturnType<typeof useDeckStore.getState> => useDeckStore.getState();

/** What the stream keeps clear above the dock, so a message scrolled into view is not touching it. */
const DOCK_GAP = 24;

const titleOf = (i: DockItem): string => (i.kind === 'request' ? i.request.title : i.card.title);

function FoldedLine({
  item,
  count,
  onOpen,
}: {
  item: DockItem;
  count: number;
  onOpen(fromKeyboard: boolean): void;
}): JSX.Element {
  const title = titleOf(item);
  return (
    <button
      type="button"
      className="dc-fold"
      data-testid="decision-fold"
      aria-expanded={false}
      aria-label={`${title}, ${count} waiting for you`}
      onClick={(e) => onOpen(e.detail === 0)}
    >
      <span className="dc-dot" aria-hidden />
      <span className="dc-fold-title">{title}</span>
      {count > 1 ? <span className="dc-pos">{count}</span> : null}
      <ChevronUp size={16} aria-hidden />
    </button>
  );
}

/** `2 of 5`, opening a list of everything waiting so any one is a pick away. */
function DeckPosition({
  dockId,
  items,
  at,
}: {
  dockId: string;
  items: readonly DockItem[];
  at: number;
}): JSX.Element {
  const position = `${at + 1} of ${items.length}`;
  return (
    <MenuButton
      className="dc-pos"
      triggerProps={{
        className: 'dc-pos-trigger',
        'data-testid': 'decision-position',
        'aria-label': `${position}, go to another`,
      }}
      popup="listbox"
      popupClassName="dc-jump"
      popupTestId="decision-jump"
      popupLabel="Go to"
      maxHeight={360}
      trigger={
        <>
          {position}
          <ChevronDown size={14} aria-hidden />
        </>
      }
    >
      {(close) =>
        items.map((c, i) => (
          <button
            key={c.id}
            type="button"
            role="option"
            aria-selected={i === at}
            className={`menu-item dc-jump-option${i === at ? ' selected' : ''}`}
            data-testid="decision-jump-option"
            onClick={() => {
              close();
              deck().openCard(dockId, c.id);
            }}
          >
            <span className="dc-jump-num">{i + 1}</span>
            <span className="dc-jump-title">{titleOf(c)}</span>
          </button>
        ))
      }
    </MenuButton>
  );
}

/** The position, what the card is, and the fold. `actions` sit before the fold. */
function DockHead({
  dockId,
  items,
  at,
  lead,
  actions,
}: {
  dockId: string;
  items: readonly DockItem[];
  at: number;
  lead?: string;
  actions: JSX.Element;
}): JSX.Element {
  return (
    <div className="dc-head">
      {items.length > 1 ? <DeckPosition dockId={dockId} items={items} at={at} /> : null}
      {lead === undefined ? null : <span data-testid="request-lead">{lead}</span>}
      <span className="dc-spacer" />
      {actions}
      <button
        type="button"
        className="icon-btn dc-icon"
        aria-label="Fold"
        title="Fold (Esc)"
        data-testid="decision-close"
        onClick={() => deck().fold(dockId)}
      >
        <ChevronDown size={16} aria-hidden />
      </button>
    </div>
  );
}

function OpenRequestCard({
  dockId,
  item,
  items,
  answerer,
  focusOnOpen,
}: {
  dockId: string;
  item: Extract<DockItem, { kind: 'request' }>;
  items: readonly DockItem[];
  answerer: RefObject<Answerer | null>;
  focusOnOpen: boolean;
}): JSX.Element {
  const self = useRef<HTMLDivElement>(null);
  const { request } = item;
  // Counted from when it is first drawn: a press that lands as a card takes another's place is not for this one.
  useEffect(() => cardShown(request.requestId), [request.requestId]);
  const keys = useDecisionKeys(self, {
    step: (by) => deck().step(dockId, items, by),
    fold: () => deck().fold(dockId),
    windowKeys: false,
  });
  useEffect(() => {
    if (focusOnOpen) self.current?.focus();
  }, [focusOnOpen]);
  return (
    <div
      ref={self}
      className="dc-card"
      role="group"
      aria-label="Request"
      tabIndex={-1}
      data-testid="request-card"
      data-group={request.group}
      onKeyDown={keys.onKeyDown}
    >
      <DockHead
        dockId={dockId}
        items={items}
        at={items.indexOf(item)}
        lead="Paused until you answer"
        actions={
          <button
            type="button"
            className="icon-btn dc-icon"
            aria-label="Agent access settings"
            title="Agent access"
            data-testid="request-settings"
            onClick={() => openPath('/settings/agent-access')}
          >
            <SlidersHorizontal size={16} aria-hidden />
          </button>
        }
      />
      <RequestBody request={request} />
      <RequestAnswers request={request} answerer={answerer} />
    </div>
  );
}

function OpenDecisionCard({
  dockId,
  chatId,
  card,
  items,
  answerer,
  focusOnOpen,
}: {
  dockId: string;
  chatId: string;
  card: DecisionView;
  items: readonly DockItem[];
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
  const at = items.findIndex((c) => c.id === card.id);
  const cards = items.filter((i) => i.kind === 'decision').map((i) => i.card);
  const keys = useDecisionKeys(self, {
    step: (by) => deck().step(dockId, items, by),
    fold: () => deck().fold(dockId),
    // The keys reach a card from anywhere on the page only while no request is waiting: a request is answered from
    // its own card.
    windowKeys: !items.some((i) => i.kind === 'request'),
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
      <DockHead
        dockId={dockId}
        items={items}
        at={at}
        actions={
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
        }
      />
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
          ...(cards.length > 1
            ? [
                {
                  id: 'dismiss-all',
                  label: 'Dismiss all',
                  icon: <ListX size={14} aria-hidden />,
                  danger: true,
                  run: () => void dismissAll(chatId, cards),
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
  branchId,
  answerer,
}: {
  chatId: string;
  /** A side thread's dock lists that thread's requests. */
  branchId?: string;
  answerer: RefObject<Answerer | null>;
}): JSX.Element | null {
  const { items, current, open } = useDock(chatId, branchId);
  const dockId = dockKey(chatId, branchId);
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
  }, [current === undefined]);
  if (current === undefined) return null;
  return (
    <div ref={dock} className="dc-dock" data-testid="decision-dock">
      {!open ? (
        <FoldedLine
          item={current}
          count={items.length}
          onOpen={(fromKeyboard) => {
            focusOnOpen.current = fromKeyboard;
            deck().openCard(dockId, current.id);
          }}
        />
      ) : current.kind === 'request' ? (
        <OpenRequestCard
          key={current.id}
          dockId={dockId}
          item={current}
          items={items}
          answerer={answerer}
          focusOnOpen={focusOnOpen.current}
        />
      ) : (
        <OpenDecisionCard
          key={current.id}
          dockId={dockId}
          chatId={chatId}
          card={current.card}
          items={items}
          answerer={answerer}
          focusOnOpen={focusOnOpen.current}
        />
      )}
    </div>
  );
}
