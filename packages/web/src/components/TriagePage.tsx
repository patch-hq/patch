// TriagePage — experimental (spec/14 § Triage). Every chat waiting on you, as a
// list of cards: the agent's last message, drawn as the chat draws it, and the
// chat's own composer under it. Sending (or Mark read) takes the card away and
// puts the cursor in the next one; a chat that finishes while you work joins
// the end.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore, findTabByKey, tabKey, MIN_GROUP_WIDTH_PX } from '../stores/layoutStore.js';
import {
  lastAssistantMessage,
  loadHandled,
  saveHandled,
  triageQueue,
  triageReason,
} from '../lib/triageQueue.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { relativeTime } from '../lib/relativeTime.js';
import { SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../lib/responsiveShell.js';
import { useSend } from '../chat/useSend.js';
import { usePromote } from '../chat/useChatActions.js';
import type { ChatRow } from '../stores/types.js';
import { Markdown } from './Markdown.js';
import { Composer } from './Composer.js';
import { HookBlockCard } from './HookBlockCard.js';
import { NavHistoryControls } from './NavHistoryControls.js';
import type { PatchWs } from '../api/ws.js';

const TRIAGE_TAB = tabKey({ kind: 'page', page: 'triage' });

/**
 * Show a chat in the group to the right of the Triage page, so the list stays
 * on screen while you read. Where there is no room for two groups side by side
 * the chat simply takes over, as a sidebar click would.
 */
export function openBesideTriage(chatId: string): void {
  const layout = useLayoutStore.getState();
  if (window.innerWidth < SIDEBAR_AUTO_COLLAPSE_WIDTH + MIN_GROUP_WIDTH_PX) {
    layout.showChat(chatId);
    return;
  }
  const at = layout.groups.findIndex((g) => findTabByKey(g.root, TRIAGE_TAB) !== null);
  const beside = at >= 0 ? layout.groups[at + 1] : undefined;
  if (beside) layout.showChat(chatId, { groupId: beside.id });
  else layout.showChat(chatId, { newGroup: true, ...(at >= 0 ? { at: at + 1 } : {}) });
}

function TriageCard({
  row,
  ws,
  first,
  onHandled,
}: {
  row: ChatRow;
  ws: PatchWs | null;
  first: boolean;
  onHandled(chatId: string): void;
}): JSX.Element {
  const chatId = row.chatId;
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const message = lastAssistantMessage(timeline);
  const handlePromote = usePromote(chatId, ws);
  const {
    handleSend,
    hookChecking,
    hookBlock,
    handleHookSendAnyway,
    handleHookEdit,
    handleHookUseSuggestion,
  } = useSend({
    chatId,
    ws,
    row,
    turnEdit: null,
    handleFork: () => Promise.resolve(false),
    endTurnEdit: () => {},
    handlePromote,
  });

  // The transcript of a chat nobody has opened is not loaded yet; ask for it.
  useEffect(() => {
    if (ws) ws.requestHistory(chatId);
  }, [chatId, ws]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el && !expanded) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [message, expanded]);

  return (
    <section className="triage-card" data-testid="triage-card" data-chat-id={chatId}>
      <header className="triage-card-head">
        <span className="triage-chip" data-testid="triage-reason">
          {triageReason(row)}
        </span>
        <h2 className="triage-title" data-testid="triage-title">
          {deriveChatTitle(row.name ?? null)}
        </h2>
        <span className="triage-when">{relativeTime(row.lastUpdated)}</span>
        <button
          type="button"
          className="triage-mark-read"
          data-testid="triage-mark-read"
          onClick={() => {
            useChatStore.getState().markRead(chatId);
            onHandled(chatId);
          }}
        >
          Mark read
        </button>
        <button
          type="button"
          className="triage-open"
          data-testid="triage-open"
          aria-label="Open chat"
          title="Open chat"
          onClick={() => openBesideTriage(chatId)}
        >
          <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="msg msg-assistant triage-message" data-testid="triage-message">
        {message === null ? (
          <p className="triage-loading">
            {timeline ? 'No message from the agent yet.' : 'Loading…'}
          </p>
        ) : (
          <>
            <div className="msg-content-row">
              <div
                ref={bodyRef}
                className={`content md${expanded ? '' : ' triage-clamped'}${long && !expanded ? ' triage-faded' : ''}`}
              >
                <Markdown content={message} />
              </div>
            </div>
            {long ? (
              <button
                type="button"
                className="msg-collapse-toggle triage-expand"
                data-testid="triage-expand"
                aria-expanded={expanded}
                aria-label={expanded ? 'Show less' : 'Show more'}
                title={expanded ? 'Show less' : 'Show more'}
                onClick={() => setExpanded((v) => !v)}
              >
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            ) : null}
          </>
        )}
      </div>
      {hookBlock ? (
        <HookBlockCard
          results={hookBlock.results.filter((r) => r.status !== 'ok' || r.decision === 'block')}
          onUseSuggestion={handleHookUseSuggestion}
          onEdit={handleHookEdit}
          onSendAnyway={() => {
            handleHookSendAnyway();
            onHandled(chatId);
          }}
        />
      ) : null}
      <Composer
        chatId={chatId}
        autoFocus={first}
        placeholder="Reply"
        checking={hookChecking}
        onSend={async (text, opts) => {
          const ok = await handleSend(text, opts);
          if (ok === false) return false;
          useChatStore.getState().markRead(chatId);
          onHandled(chatId);
        }}
      />
    </section>
  );
}

export function TriagePage({ ws }: { ws: PatchWs | null }): JSX.Element {
  const chats = useChatStore((s) => s.chats);
  const [handled, setHandled] = useState<Record<string, number>>(loadHandled);
  // Every chat that has had a card this visit (see `triageQueue`).
  const shown = useRef(new Set<string>());
  const queue = useMemo(() => triageQueue(chats, handled, shown.current), [chats, handled]);
  for (const r of queue) shown.current.add(r.chatId);
  const listRef = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<number | null>(null);

  function handle(chatId: string): void {
    focusAfter.current = queue.findIndex((r) => r.chatId === chatId);
    shown.current.delete(chatId);
    const seq = useChatStore.getState().chats[chatId]?.lastSeq ?? 0;
    const next = { ...handled, [chatId]: seq };
    saveHandled(next, useChatStore.getState().chats);
    setHandled(next);
  }

  // The card that took the place of the one just handled gets the cursor.
  useEffect(() => {
    const at = focusAfter.current;
    if (at === null) return;
    focusAfter.current = null;
    const cards = listRef.current?.querySelectorAll<HTMLElement>('[data-testid="triage-card"]');
    if (!cards || cards.length === 0) return;
    cards[Math.min(at, cards.length - 1)]!.querySelector<HTMLTextAreaElement>('textarea')?.focus();
  }, [queue]);

  return (
    <main className="triage-route" data-testid="triage-route">
      <header className="route-head">
        <div className="route-head-title">
          <NavHistoryControls />
        </div>
        <span className="triage-count" data-testid="triage-count">
          {queue.length} waiting
        </span>
      </header>
      {queue.length > 0 ? (
        <div className="triage-list" ref={listRef} data-testid="triage-list">
          {queue.map((row, i) => (
            <TriageCard key={row.chatId} row={row} ws={ws} first={i === 0} onHandled={handle} />
          ))}
        </div>
      ) : (
        <p className="triage-empty" data-testid="triage-empty">
          Nothing waiting.
        </p>
      )}
    </main>
  );
}
