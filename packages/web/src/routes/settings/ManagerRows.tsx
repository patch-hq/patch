// The Manager rows the generic rows cannot draw: what is waiting to be sent to
// the Manager, and the current session.

import type { JSX } from 'react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SPECIAL_THREAD_IDS, finishedStatusLine, count, errorCopy } from '@patch/wire';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { serverSays } from './ManagerHomeGroup.js';
import { Row } from './ui.js';

export const MANAGER_SESSION_QUERY = ['manager-session'] as const;
export const MANAGER_FINISHED_QUERY = ['manager-finished'] as const;

/** Finished chats → what is waiting and when the last delivery went (spec/06 § Finished chats). */
function useFinishedStatusLine(): JSX.Element | string {
  const status = useQuery({
    queryKey: MANAGER_FINISHED_QUERY,
    queryFn: () => api.getManagerFinished(),
    refetchInterval: 30_000,
  });
  if (status.isError) {
    return (
      <span className="set-sub-error" data-testid="manager-finished-error">
        {serverSays(status.error)}
      </span>
    );
  }
  if (!status.isSuccess) return 'Loading…';
  return finishedStatusLine(status.data);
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
  const session = chat.data?.session;
  let sub: JSX.Element | string;
  if (chat.isError) {
    sub = (
      <span className="set-sub-error" data-testid="manager-session-error">
        {serverSays(chat.error)}
      </span>
    );
  } else if (!chat.isSuccess) {
    sub = 'Loading…';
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
