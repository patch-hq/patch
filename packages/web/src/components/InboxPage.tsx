// InboxPage — experimental (spec/14 § Inbox). Everything waiting on you in one
// list, oldest first: each open decision card, and each chat to reply to with
// what it left you (its open reports, or else its last message) over a reply
// box. One at a time, or all of them unfolded; either way, dealing with a card
// takes it away and the next one takes its place.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ArrowUpRight, CheckCheck, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReportView } from '@patch/wire';
import { errorCopy } from '@patch/wire';
import {
  type ChatRow,
  type Connection,
  type InboxItem,
  holdChat,
  inboxIndex,
  inboxQueue,
  lastAssistantMessage,
  openChat,
  relativeTime,
  useChatHistoryView,
  useChatRows,
  useChatStore,
  useExperimental,
  useReportsStore,
  visibleReports,
} from '@patch/client';
import { useShallow } from 'zustand/react/shallow';
import { useUiStore } from '../stores/uiStore.js';
import { openRef } from '../lib/open.js';
import { type InboxMode, loadHandled, loadMode, saveHandled, saveMode } from '../lib/inboxState.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { setChatsRead } from '../lib/chatReadMarks.js';
import { SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../lib/responsiveShell.js';
import { useSend } from '../chat/useSend.js';
import { Markdown } from './Markdown.js';
import { Composer } from './Composer.js';
import { DecisionCard, useDecisionSettling, type DeckEntry } from './DecisionCards.js';
import { HookBlockCard } from './HookBlockCard.js';
import { LoadState } from './LoadState.js';

export function InboxPage({ ws }: { ws: Connection | null }): JSX.Element {
  const on = useExperimental('experimentalInbox');
  if (!on) {
    return (
      <main className="inbox-route" data-testid="inbox-route">
        <p className="inbox-empty" data-testid="inbox-off">
          Inbox is off. Turn it on in Settings → Experimental features.
        </p>
      </main>
    );
  }
  return <Inbox ws={ws} />;
}

/** What the chat left you, in full: its open reports, or else its last message. */
function Left({
  chatId,
  reports,
  ws,
}: {
  chatId: string;
  reports: ReportView[];
  ws: Connection | null;
}): JSX.Element {
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const message = lastAssistantMessage(timeline);
  const history = useChatHistoryView(chatId);
  return (
    <div className="msg msg-assistant inbox-message" data-testid="inbox-message">
      {reports.length === 0 && message === null ? (
        history.view === 'shown' ? (
          <p className="inbox-loading">No message from the agent yet.</p>
        ) : (
          <LoadState
            view={history.view}
            failed={{ text: history.error ?? '' }}
            onRetry={() => ws?.requestHistory(chatId, { force: true })}
          />
        )
      ) : (
        <div className="msg-content-row">
          <div className="content md">
            {reports.length > 0 ? (
              reports.map((r) => (
                <section key={r.id} data-testid={`inbox-report-${r.id}`}>
                  <h3 className="report-title">{r.title}</h3>
                  <Markdown content={r.body} />
                </section>
              ))
            ) : (
              <Markdown content={message ?? ''} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The chat's own composer cut down to its input. */
function Reply({
  row,
  ws,
  autoFocus,
  onSent,
}: {
  row: ChatRow;
  ws: Connection | null;
  autoFocus: boolean;
  onSent(): void;
}): JSX.Element {
  const { chatId } = row;
  const { handleSend, hookBlock, handleHookSendAnyway, handleHookEdit, handleHookUseSuggestion } =
    useSend({
      chatId,
      ws,
      row,
      turnEdit: null,
      handleFork: () => Promise.resolve(false),
      endTurnEdit: () => {},
    });
  return (
    <>
      {hookBlock ? (
        <HookBlockCard
          results={hookBlock.results.filter((r) => r.status !== 'ok' || r.decision === 'block')}
          onUseSuggestion={handleHookUseSuggestion}
          onEdit={handleHookEdit}
          onSendAnyway={() => {
            if (handleHookSendAnyway()) onSent();
          }}
        />
      ) : null}
      <Composer
        chatId={chatId}
        autoFocus={autoFocus}
        minimal
        placeholder="Reply"
        onSend={async (text, opts) => {
          // With no connection nothing can go: keep the card and the text.
          if (!ws) {
            useUiStore.getState().pushError(errorCopy.title('notConnected'));
            return false;
          }
          const sent = await handleSend(text, opts);
          // Only a reply that reached the agent answers the card: a failed
          // send keeps it, and a slash command run here (`/clear`) sent nothing.
          if (sent !== true) return sent;
          onSent();
        }}
      />
    </>
  );
}

function ChatCard({
  item,
  row,
  ws,
  autoFocus,
  onHandled,
}: {
  item: Extract<InboxItem, { kind: 'chat' }>;
  /** Absent for a report whose chat this device does not hold: it can be read and cleared, not answered. */
  row: ChatRow | undefined;
  ws: Connection | null;
  autoFocus: boolean;
  onHandled(chatId: string): void;
}): JSX.Element {
  const { chatId } = item;
  const known = row !== undefined;
  // Open the chat as the chat view does (paint what the device holds, then ask the server for
  // what is newer), holding its transcript for as long as the card is up: only the last few
  // chats opened stay in memory otherwise, and a longer list would never get its messages.
  useEffect(() => {
    if (!ws || !known) return;
    const release = holdChat(chatId);
    void openChat(ws, chatId);
    return release;
  }, [chatId, ws, known]);

  const markRead = async (): Promise<void> => {
    if (!known || (await setChatsRead([chatId], true))) onHandled(chatId);
  };

  return (
    <section className="inbox-card" data-testid="inbox-card" data-chat-id={chatId}>
      <header className="inbox-card-head">
        <h2 className="inbox-title" data-testid="inbox-title">
          {deriveChatTitle(row?.name ?? null)}
        </h2>
        <span className="inbox-when">{relativeTime(item.at)}</span>
        <button
          type="button"
          className="icon-btn"
          data-testid="inbox-mark-read"
          aria-label="Mark read"
          title="Mark read"
          onClick={() => void markRead()}
        >
          <CheckCheck size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          data-testid="inbox-open"
          aria-label="Open chat"
          title="Open chat"
          onClick={() => openRef({ kind: 'chat', chatId }, 'beside')}
        >
          <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </header>
      <Left chatId={chatId} reports={item.reports} ws={ws} />
      {row ? (
        <Reply row={row} ws={ws} autoFocus={autoFocus} onSent={() => onHandled(chatId)} />
      ) : null}
    </section>
  );
}

const MODES: { mode: InboxMode; label: string }[] = [
  { mode: 'one', label: 'One at a time' },
  { mode: 'all', label: 'All' },
];

/**
 * Every chat that has had a card for its message since the app loaded (see
 * `inboxQueue`). Held outside the page so it outlives it: on a phone, Open chat
 * replaces the page, and the card for the chat you went to read must be there on return.
 */
const shownThisSession = new Set<string>();

/** Test seam: forget the cards shown so far, as a fresh load would. */
export function resetInboxSession(): void {
  shownThisSession.clear();
}

function Inbox({ ws }: { ws: Connection | null }): JSX.Element {
  const chats = useChatRows();
  const reports = useReportsStore(useShallow(visibleReports));
  const loadError = useReportsStore((s) => s.loadError);
  const [mode, setMode] = useState<InboxMode>(loadMode);
  const [handled, setHandled] = useState<Record<string, number>>(loadHandled);

  const queue = useMemo(
    () => inboxQueue(chats, reports, handled, shownThisSession),
    [chats, reports, handled],
  );
  const entries = useMemo<DeckEntry[]>(
    () =>
      queue.flatMap((i) =>
        i.kind === 'decision'
          ? [
              {
                chatId: i.chatId,
                card: i.card,
                chatName: deriveChatTitle(chats[i.chatId]?.name ?? null),
              },
            ]
          : [],
      ),
    [queue, chats],
  );
  const deciding = useDecisionSettling(entries);
  const items = queue.filter((i) => i.kind === 'chat' || !deciding.settled.has(i.card.id));
  // A report's card goes with the report, wherever it was dealt with, so only a message's is kept.
  for (const i of items)
    if (i.kind === 'chat' && i.reports.length === 0) shownThisSession.add(i.chatId);

  // One at a time: the item on screen, and where it stood, for when it goes.
  const [current, setCurrent] = useState<string | null>(null);
  const lastIndex = useRef(0);
  const index = inboxIndex(items, current, lastIndex.current);
  lastIndex.current = index;
  const currentKey = items[index]?.key ?? null;
  useEffect(() => setCurrent(currentKey), [currentKey]);
  const step = (by: number): void => setCurrent(items[index + by]?.key ?? currentKey);

  // Sends settle after the hook check, so a handler can run a render or two
  // after it was made: read the current list, never the one it closed over.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const listRef = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<number | null>(null);
  const leaving = (key: string): void => {
    focusAfter.current = mode === 'one' ? 0 : itemsRef.current.findIndex((i) => i.key === key);
  };

  function handle(chatId: string): void {
    leaving(`chat:${chatId}`);
    // Handling the card is being done with the chat's reports (spec/09 § `patch_report`, Done).
    useReportsStore
      .getState()
      .markChatDone(chatId)
      .catch((err: unknown) => {
        useUiStore.getState().pushError(errorCopy.failed('mark done'), {
          detail: err instanceof Error ? err : String(err),
        });
      });
    shownThisSession.delete(chatId);
    const seq = useChatStore.getState().chats[chatId]?.lastSeq ?? 0;
    setHandled((prev) => {
      const next = { ...prev, [chatId]: seq };
      saveHandled(next, useChatStore.getState().chats);
      return next;
    });
  }

  // The card that took the place of the one just dealt with gets the cursor.
  const keys = items.map((i) => i.key).join(' ');
  useEffect(() => {
    const at = focusAfter.current;
    if (at === null || at < 0) return;
    focusAfter.current = null;
    const cards = listRef.current?.querySelectorAll<HTMLElement>('.inbox-card');
    const next = cards?.[Math.min(at, cards.length - 1)];
    (next?.querySelector<HTMLElement>('.composer-input') ?? next)?.focus();
  }, [keys]);

  // A card takes the cursor on arrival only where that does not throw up a
  // phone's keyboard over the list.
  const focusFirst = window.innerWidth >= SIDEBAR_AUTO_COLLAPSE_WIDTH;
  const one = mode === 'one';
  const onScreen = one ? items.slice(index, index + 1) : items;

  return (
    <main className="inbox-route" data-testid="inbox-route">
      <div className="inbox-list" ref={listRef} data-testid="inbox-list">
        {loadError ? (
          <p className="inbox-error" data-testid="inbox-load-error">
            {loadError}
          </p>
        ) : null}
        {items.length === 0 ? (
          <p className="inbox-empty" data-testid="inbox-empty">
            Nothing waiting.
          </p>
        ) : (
          <div className="inbox-bar">
            <div className="fx-mode" role="radiogroup" aria-label="Show">
              {MODES.map((m) => (
                <button
                  key={m.mode}
                  type="button"
                  role="radio"
                  aria-checked={mode === m.mode}
                  className={mode === m.mode ? 'on' : ''}
                  data-testid={`inbox-mode-${m.mode}`}
                  onClick={() => {
                    setMode(m.mode);
                    saveMode(m.mode);
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="inbox-pager">
              {one ? (
                <button
                  type="button"
                  className="icon-btn"
                  data-testid="inbox-prev"
                  aria-label="Previous"
                  title="Previous"
                  disabled={index === 0}
                  onClick={() => step(-1)}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
              ) : null}
              <span data-testid="inbox-count">
                {one ? `${index + 1} of ${items.length}` : items.length}
              </span>
              {one ? (
                <button
                  type="button"
                  className="icon-btn"
                  data-testid="inbox-next"
                  aria-label="Next"
                  title="Next"
                  disabled={index === items.length - 1}
                  onClick={() => step(1)}
                >
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        )}
        {onScreen.map((item, i) => {
          if (item.kind === 'chat') {
            return (
              <ChatCard
                key={item.key}
                item={item}
                row={chats[item.chatId]}
                ws={ws}
                autoFocus={focusFirst && i === 0}
                onHandled={handle}
              />
            );
          }
          const entry = entries.find((e) => e.card.id === item.card.id)!;
          return (
            <DecisionCard
              key={item.key}
              entry={entry}
              listed={{ when: relativeTime(item.at) }}
              position={one ? { index, count: items.length } : undefined}
              onPrev={() => step(-1)}
              onNext={() => step(1)}
              onSettle={(action) => {
                leaving(item.key);
                void deciding.settle(entry, action, () => setCurrent(item.key));
              }}
              ticking={deciding.ticking}
              error={deciding.errors[item.card.id]}
            />
          );
        })}
      </div>
    </main>
  );
}
