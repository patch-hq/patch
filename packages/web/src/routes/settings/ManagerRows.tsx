// The Manager rows the generic rows cannot draw: where it lives, what is
// waiting to be sent to it, and the current session.

import type { JSX } from 'react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SPECIAL_THREAD_IDS, finishedStatusLine, count, errorCopy } from '@patch/wire';
import { useChatRow, useChatStore, useHostName, waitWords, type LoadView } from '@patch/client';
import { useQueryView } from '../../lib/useQueryView.js';
import { api, ApiError } from '../../api/rest.js';
import { MoveChatModal } from '../../components/MoveChatModal.js';
import { Toggle } from '../../components/Toggle.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Row } from './ui.js';

export const MANAGER_SESSION_QUERY = ['manager-session'] as const;
export const MANAGER_FINISHED_QUERY = ['manager-finished'] as const;

/** The server's own sentence for a refusal, else the thrown message. */
export function serverSays(e: unknown): string {
  if (e instanceof ApiError) {
    const m = (e.body as { message?: unknown } | null)?.message;
    if (typeof m === 'string' && m !== '') return m;
  }
  return (e as Error).message;
}

/** Auto manager is the Manager's `disabled` flag turned the other way round (spec/06 § Auto manager). */
export function ManagerAutoRow(): JSX.Element {
  const row = useChatRow(SPECIAL_THREAD_IDS.manager);
  const patchRow = useChatStore((s) => s.patchRow);
  const pushError = useUiStore((s) => s.pushError);

  async function setAuto(next: boolean): Promise<void> {
    patchRow(SPECIAL_THREAD_IDS.manager, { disabled: !next });
    try {
      await api.disableChat(SPECIAL_THREAD_IDS.manager, !next);
    } catch (err) {
      patchRow(SPECIAL_THREAD_IDS.manager, { disabled: next });
      pushError(errorCopy.failed('update'), { detail: err as Error });
    }
  }

  return (
    <Row title="Auto manager" testid="manager-auto-row">
      <Toggle
        checked={row !== undefined && !row.disabled}
        onChange={(next) => void setAuto(next)}
        ariaLabel="Auto manager"
        testid="manager-auto"
        disabled={!row}
      />
    </Row>
  );
}

/** Home → the host and folder the Manager chat lives in; Move is the ordinary chat move. */
export function ManagerHomeRow(): JSX.Element {
  const row = useChatRow(SPECIAL_THREAD_IDS.manager);
  const host = useHostName(row?.hostId ?? '');
  const [moving, setMoving] = useState(false);
  const sub = row ? (host === null ? row.folder : `${host} · ${row.folder}`) : '';
  return (
    <Row title="Home host" sub={sub} testid="manager-home">
      <button
        type="button"
        className="set-link"
        data-testid="manager-home-move"
        disabled={!row}
        onClick={() => setMoving(true)}
      >
        Move…
      </button>
      {moving && row ? <MoveChatModal row={row} onClose={() => setMoving(false)} /> : null}
    </Row>
  );
}

/** A status line with nothing to say yet: loading, waiting, or slow or refused with Retry. */
function LineWait({
  view,
  failed,
  onRetry,
  testid,
}: {
  view: LoadView;
  failed: string;
  onRetry(): void;
  testid: string;
}): JSX.Element {
  const stuck = view === 'failed' || view === 'slow';
  return (
    <span
      className={view === 'failed' ? 'set-sub-error' : undefined}
      data-testid={view === 'failed' ? testid : undefined}
    >
      {view === 'failed' ? failed : waitWords(view)}{' '}
      {stuck ? (
        <button type="button" className="set-link" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </span>
  );
}

/** Finished chats → what is waiting and when the last delivery went (spec/06 § Finished chats). */
function useFinishedStatusLine(): JSX.Element | string {
  const status = useQuery({
    queryKey: MANAGER_FINISHED_QUERY,
    queryFn: () => api.getManagerFinished(),
    refetchInterval: 30_000,
  });
  const { view, retry } = useQueryView(status, MANAGER_FINISHED_QUERY);
  if (status.data !== undefined) return finishedStatusLine(status.data);
  return (
    <LineWait
      view={view}
      failed={status.error ? serverSays(status.error) : ''}
      onRetry={retry}
      testid="manager-finished-error"
    />
  );
}

/** `today 09:12`, `yesterday 18:40`, `3 Nov 09:12`. */
export function sessionStarted(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = (t: number): string => new Date(t).toDateString();
  if (day(at) === day(now)) return `today ${time}`;
  if (day(at) === day(now - 86_400_000)) return `yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

/**
 * Context → This session (spec/06 § Bounded context): the current session's
 * message count and start, and Clear, a fresh session with nothing carried.
 */
export function ManagerSessionRow(): JSX.Element {
  const queryClient = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const [busy, setBusy] = useState(false);
  const chat = useQuery({
    queryKey: MANAGER_SESSION_QUERY,
    queryFn: () => api.getChat(SPECIAL_THREAD_IDS.manager),
    refetchInterval: 30_000,
  });
  const { view, retry } = useQueryView(chat, MANAGER_SESSION_QUERY);
  const session = chat.data?.session;
  let sub: JSX.Element | string;
  if (chat.data === undefined) {
    sub = (
      <LineWait
        view={view}
        failed={chat.error ? serverSays(chat.error) : ''}
        onRetry={retry}
        testid="manager-session-error"
      />
    );
  } else if (session === undefined) {
    sub = 'Not reported by the home host yet';
  } else if (session === null) {
    sub = 'No session yet';
  } else {
    sub = `${count(session.messages, 'message')} · started ${sessionStarted(session.startedAt)}`;
  }

  async function clear(): Promise<void> {
    setBusy(true);
    try {
      await api.rotateChat(SPECIAL_THREAD_IDS.manager, { carry: false });
      await queryClient.invalidateQueries({ queryKey: MANAGER_SESSION_QUERY });
    } catch (e) {
      pushError(errorCopy.failed('clear session'), { detail: serverSays(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Row title="This session" sub={sub} testid="manager-session">
      <button
        type="button"
        className="set-link"
        data-testid="manager-clear"
        disabled={busy || !session}
        onClick={() => void clear()}
      >
        Clear
      </button>
    </Row>
  );
}

export function ManagerFinishedStatusRow(): JSX.Element {
  return <Row title="Status" sub={useFinishedStatusLine()} testid="manager-finished-status" />;
}
