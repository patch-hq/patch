// InboxPage — experimental (spec/14 § Inbox). Everything agents have put to you:
// the open decision cards across chats, then the open reports (`reports.state`),
// then the done reports, loaded a page at a time when the Done section opens.

import { useState } from 'react';
import type { JSX } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReportView } from '@patch/wire';
import { errorCopy } from '@patch/wire';
import { useChatRows, useExperimental, useReportsStore, visibleReports } from '@patch/client';
import { useShallow } from 'zustand/react/shallow';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { openRef } from '../lib/open.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { setChatsRead } from '../lib/chatReadMarks.js';
import { useOpenDecisions } from '../lib/openDecisions.js';
import { DecisionDeck } from './DecisionCards.js';
import { ReportCard } from './ReportCard.js';

export function InboxPage(): JSX.Element {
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
  return <Inbox />;
}

function Inbox(): JSX.Element {
  const chats = useChatRows();
  const decisions = useOpenDecisions();
  const reports = useReportsStore(useShallow(visibleReports));
  const loadError = useReportsStore((s) => s.loadError);
  const waiting = decisions.length + reports.length;
  const chatName = (chatId: string): string => deriveChatTitle(chats[chatId]?.name ?? null);
  const openChat = (chatId: string): void => openRef({ kind: 'chat', chatId }, 'beside');

  const done = (r: ReportView): void => {
    useReportsStore
      .getState()
      .markDone(r.id)
      .then(() => setChatsRead([r.chatId], true))
      .catch((err: unknown) => {
        useUiStore.getState().pushError(errorCopy.failed('mark done'), {
          detail: err instanceof Error ? err : String(err),
        });
      });
  };

  return (
    <main className="inbox-route" data-testid="inbox-route">
      <header className="route-head">
        {waiting > 0 ? (
          <span className="inbox-count" data-testid="inbox-count">
            {waiting} waiting
          </span>
        ) : null}
      </header>
      <div className="inbox-list">
        {loadError ? (
          <p className="inbox-error" data-testid="inbox-load-error">
            {loadError}
          </p>
        ) : null}
        {decisions.length > 0 ? (
          <section data-testid="inbox-decisions">
            <DecisionDeck entries={decisions} />
          </section>
        ) : null}
        {reports.map((r) => (
          <ReportCard
            key={r.id}
            testId={`inbox-report-${r.id}`}
            title={r.title}
            body={r.body}
            createdAt={r.createdAt}
            chatName={chatName(r.chatId)}
            onOpenChat={() => openChat(r.chatId)}
            onDone={() => done(r)}
          />
        ))}
        {waiting === 0 ? (
          <p className="inbox-empty" data-testid="inbox-empty">
            Nothing waiting.
          </p>
        ) : null}
        <DoneSection chatName={chatName} openChat={openChat} />
      </div>
    </main>
  );
}

/** Done reports, newest done first; nothing loads until the section is opened. */
function DoneSection({
  chatName,
  openChat,
}: {
  chatName(chatId: string): string;
  openChat(chatId: string): void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState<{ reports: ReportView[]; more: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (before?: number): void => {
    setLoading(true);
    setError(null);
    api
      .listDoneReports(before)
      .then((page) =>
        setPages((prev) => ({
          reports:
            before === undefined ? page.reports : [...(prev?.reports ?? []), ...page.reports],
          more: page.more,
        })),
      )
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  };

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    // Opening reloads it: reports marked done since it was last opened are in it.
    if (next) load();
  };

  const last = pages?.reports.at(-1);
  return (
    <section data-testid="inbox-done">
      <button
        type="button"
        className="jobs-section-head inbox-done-head"
        data-testid="inbox-done-toggle"
        aria-expanded={open}
        onClick={toggle}
      >
        Done
        {open ? (
          <ChevronDown size={14} aria-hidden="true" />
        ) : (
          <ChevronRight size={14} aria-hidden="true" />
        )}
      </button>
      {open ? (
        <div className="inbox-done-list">
          {error ? (
            <p className="inbox-error" data-testid="inbox-done-error">
              Could not load done reports: {error}
            </p>
          ) : null}
          {pages?.reports.map((r) => (
            <ReportCard
              key={r.id}
              testId={`inbox-done-${r.id}`}
              title={r.title}
              body={r.body}
              createdAt={r.createdAt}
              chatName={chatName(r.chatId)}
              onOpenChat={() => openChat(r.chatId)}
              done
            />
          ))}
          {pages && pages.reports.length === 0 && !loading ? (
            <p className="inbox-empty" data-testid="inbox-done-empty">
              Nothing done yet.
            </p>
          ) : null}
          {loading ? <p className="triage-loading">Loading…</p> : null}
          {pages?.more && last?.doneAt !== undefined && !loading ? (
            <button
              type="button"
              className="btn inbox-more"
              data-testid="inbox-done-more"
              onClick={() => load(last.doneAt)}
            >
              More
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
