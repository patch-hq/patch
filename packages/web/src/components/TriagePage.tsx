// TriagePage — experimental (spec/14 § Triage). Every chat waiting on you, as a
// list of cards: the chat's open report, or else the agent's last message, drawn
// as the chat draws it, and a reply box under it. Sending (or Mark read) takes the card away and
// puts the cursor in the next one; a chat that finishes while you work joins
// the end.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ArrowUpRight, CheckCheck, ChevronDown } from 'lucide-react';
import {
  type ChatRow,
  type Connection,
  openChat,
  openReportFor,
  useChatRows,
  useChatStore,
  useExperimental,
  useReportsStore,
  lastAssistantMessage,
  triageQueue,
  relativeTime,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { errorCopy } from '@patch/wire';
import { openRef } from '../lib/open.js';
import { loadHandled, saveHandled } from '../lib/triageHandled.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { SIDEBAR_AUTO_COLLAPSE_WIDTH } from '../lib/responsiveShell.js';
import { useSend } from '../chat/useSend.js';
import { setChatsRead } from '../lib/chatReadMarks.js';
import { Markdown } from './Markdown.js';
import { Composer } from './Composer.js';
import { HookBlockCard } from './HookBlockCard.js';

function TriageCard({
  row,
  ws,
  first,
  onHandled,
}: {
  row: ChatRow;
  ws: Connection | null;
  first: boolean;
  onHandled(chatId: string): void;
}): JSX.Element {
  const chatId = row.chatId;
  const timeline = useChatStore((s) => s.timelines[chatId]);
  const report = useReportsStore((s) => openReportFor(s, chatId));
  const message = lastAssistantMessage(timeline);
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
  });

  // Open the chat as the chat view does: hold its transcript in memory (a chat not on screen
  // would otherwise only be cached, and its card would never get its message), paint what the
  // device holds, then ask the server for what is newer.
  useEffect(() => {
    if (ws) void openChat(ws, chatId);
  }, [chatId, ws]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || expanded) return;
    const measure = (): void => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    // Narrowing the window rewraps the text: a short message can become long.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [message, report, expanded]);

  return (
    <section className="triage-card" data-testid="triage-card" data-chat-id={chatId}>
      <header className="triage-card-head">
        <h2 className="triage-title" data-testid="triage-title">
          {deriveChatTitle(row.name ?? null)}
        </h2>
        <span className="triage-when">{relativeTime(row.lastUpdated)}</span>
        <button
          type="button"
          className="icon-btn triage-icon-btn"
          data-testid="triage-mark-read"
          aria-label="Mark read"
          title="Mark read"
          onClick={() => {
            void setChatsRead([chatId], true).then((done) => {
              if (done) onHandled(chatId);
            });
          }}
        >
          <CheckCheck size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn triage-icon-btn"
          data-testid="triage-open"
          aria-label="Open chat"
          title="Open chat"
          onClick={() => openRef({ kind: 'chat', chatId }, 'beside')}
        >
          <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="msg msg-assistant triage-message" data-testid="triage-message">
        {report !== null ? (
          <>
            <div className="msg-content-row">
              <div
                ref={bodyRef}
                className={`content md${expanded ? '' : ' triage-clamped'}${long && !expanded ? ' triage-faded' : ''}`}
                data-testid="triage-report"
              >
                <h3 className="report-title">{report.title}</h3>
                <Markdown content={report.body} />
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
        ) : message === null ? (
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
            if (!handleHookSendAnyway()) return;
            onHandled(chatId);
          }}
        />
      ) : null}
      <Composer
        chatId={chatId}
        autoFocus={first}
        minimal
        placeholder="Reply"
        checking={hookChecking}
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
          onHandled(chatId);
        }}
      />
    </section>
  );
}

/**
 * Every chat that has had a card since the app loaded (see `triageQueue`).
 * Held outside the page so it outlives it: on a phone, Open chat replaces the
 * page, and the card for the chat you went to read must be there on return.
 */
const shownThisSession = new Set<string>();

/** Test seam: forget the cards shown so far, as a fresh load would. */
export function resetTriageSession(): void {
  shownThisSession.clear();
}

export function TriagePage({ ws }: { ws: Connection | null }): JSX.Element {
  const on = useExperimental('experimentalTriage');
  if (!on) {
    return (
      <main className="triage-route" data-testid="triage-route">
        <p className="triage-empty" data-testid="triage-off">
          Triage is off. Turn it on in Settings → Experimental features.
        </p>
      </main>
    );
  }
  return <TriageList ws={ws} />;
}

function TriageList({ ws }: { ws: Connection | null }): JSX.Element {
  const chats = useChatRows();
  const [handled, setHandled] = useState<Record<string, number>>(loadHandled);
  const queue = useMemo(() => triageQueue(chats, handled, shownThisSession), [chats, handled]);
  for (const r of queue) shownThisSession.add(r.chatId);
  // Sends settle after the hook check, so a handler can run a render or two
  // after it was made: read the current list, never the one it closed over.
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const listRef = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<number | null>(null);
  // The first card takes the cursor only where that does not throw up a
  // phone's keyboard over the list.
  const focusFirst = window.innerWidth >= SIDEBAR_AUTO_COLLAPSE_WIDTH;

  function handle(chatId: string): void {
    // Handling the card is being done with the chat's reports (spec/09 § `patch_report`, Done).
    if (openReportFor(useReportsStore.getState(), chatId) !== null) {
      api.markChatReportsDone(chatId).catch((err: unknown) => {
        useUiStore.getState().pushError(errorCopy.failed('mark done'), {
          detail: err instanceof Error ? err : String(err),
        });
      });
    }
    focusAfter.current = queueRef.current.findIndex((r) => r.chatId === chatId);
    shownThisSession.delete(chatId);
    const seq = useChatStore.getState().chats[chatId]?.lastSeq ?? 0;
    setHandled((prev) => {
      const next = { ...prev, [chatId]: seq };
      saveHandled(next, useChatStore.getState().chats);
      return next;
    });
  }

  // The card that took the place of the one just handled gets the cursor.
  useEffect(() => {
    const at = focusAfter.current;
    if (at === null || at < 0) return;
    focusAfter.current = null;
    const cards = listRef.current?.querySelectorAll<HTMLElement>('[data-testid="triage-card"]');
    if (!cards || cards.length === 0) return;
    cards[Math.min(at, cards.length - 1)]!.querySelector<HTMLTextAreaElement>('textarea')?.focus();
  }, [queue]);

  return (
    <main className="triage-route" data-testid="triage-route">
      {queue.length > 0 ? (
        <div className="triage-list" ref={listRef} data-testid="triage-list">
          {queue.map((row, i) => (
            <TriageCard
              key={row.chatId}
              row={row}
              ws={ws}
              first={focusFirst && i === 0}
              onHandled={handle}
            />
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
