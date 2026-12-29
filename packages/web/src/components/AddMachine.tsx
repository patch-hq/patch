// Add a computer or server (spec/05 § Desktop first run, spec/14 § Settings →
// Hosts): the one command a person runs on the other machine, and the stages
// that machine reports as it installs. The first-run step and Settings → Hosts
// → Add show this same command, minted by the server.

import type { HostJoinStatus } from '@patch/client';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../api/rest.js';
import {
  endJoinTask,
  followJoinInBackground,
  joinInProgress,
  syncJoinTask,
} from '../lib/joinTask.js';
import { COPY_FAILED, useCopy } from '../lib/useCopy.js';
import { useQueryView } from '../lib/useQueryView.js';
import { ErrorDetail } from './ErrorDetail.js';
import { LoadState } from './LoadState.js';

const MB = 1024 * 1024;

/** The stages in the order they happen; `download` carries the size once the installer has it. */
export const JOIN_STAGES = [
  { id: 'connected', label: 'Connected' },
  { id: 'download', label: 'Download Patch' },
  { id: 'start', label: 'Start agents' },
] as const;

const ORDER: Record<string, number> = {
  waiting: 0,
  connected: 1,
  download: 2,
  start: 3,
  done: 4,
};

/** Where in the stages this report is: how many are finished. */
export function stagesDone(stage: HostJoinStatus['stage']): number {
  return Math.max(0, (ORDER[stage] ?? 0) - 1);
}

export function formatMb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / MB))} MB`;
}

/** What the server refused, said in words: it answers a code and the client carries only that. */
export function joinProblem(err: unknown): string {
  const code =
    err instanceof ApiError ? err.code : err instanceof Error ? err.message : String(err);
  if (code === 'nothing_published') {
    return 'There is no install package to give yet. Try again in a few minutes.';
  }
  if (code === 'release_check_failed') {
    return 'Patch could not reach GitHub to find the install files. Try again in a minute.';
  }
  if (code === 'release_unknown') {
    return 'This server does not know which release it came from, so it cannot give a command.';
  }
  if (code === 'no_address') {
    return 'This server has no public address and no relay, so another machine cannot reach it.';
  }
  return 'Could not get a command. Try again.';
}

/** The server no longer knows the code (it restarted, or forgot it): the command can never work. */
function isUnknownCode(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/** How long a run of failed polls goes on before the person is told, and how fast they are retried. */
const POLL_MS = 1000;
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 8000;
const RETRIES = 7;

/** The command, minted once per open, and what the other machine has reported since. */
export function useJoin(enabled = true): {
  command: string | null;
  code: string | null;
  status: HostJoinStatus | null;
  /** Why no command could be made. */
  startError: Error | null;
  /** The command can no longer be used: it expired, or the server no longer knows it. */
  ended: 'expired' | 'unknown' | null;
  /** The server has not answered for a while (still retrying). */
  lostContact: boolean;
  renew: () => void;
} {
  const [round, setRound] = useState(0);
  const start = useQuery({
    queryKey: ['host-join-start', round],
    queryFn: () => api.hostJoinStart(),
    enabled,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const code = start.data?.code ?? null;
  const status = useQuery({
    queryKey: ['host-join-status', code],
    queryFn: () => api.hostJoinStatus(code as string),
    enabled: code !== null,
    // A blip is retried with backoff; only a run of failures reaches the person.
    // An unknown code is not a blip, so it is not retried.
    retry: (n, err) => !isUnknownCode(err) && n < RETRIES,
    retryDelay: (n) => Math.min(RETRY_BASE_MS * 2 ** n, RETRY_MAX_MS),
    refetchInterval: (q) => {
      const s = q.state.data?.stage;
      if (s === 'done' || s === 'failed' || s === 'expired') return false;
      if (isUnknownCode(q.state.error)) return false;
      return q.state.error ? RETRY_MAX_MS : POLL_MS;
    },
  });
  // What the machine reports feeds the bell's task (spec/09); leaving this
  // screen mid-install ("Continue in background") hands the watching to
  // lib/joinTask, so the task keeps moving with nothing on screen.
  const latest = status.data;
  const unknown = isUnknownCode(status.error);
  useEffect(() => {
    if (code !== null && latest !== undefined) syncJoinTask(code, latest);
  }, [code, latest]);
  useEffect(() => {
    if (code !== null && unknown) endJoinTask(code);
  }, [code, unknown]);
  const watched = useRef<{ code: string | null; stage: HostJoinStatus['stage'] | undefined }>({
    code: null,
    stage: undefined,
  });
  watched.current = { code, stage: latest?.stage };
  useEffect(
    () => () => {
      const w = watched.current;
      if (w.code !== null && joinInProgress(w.stage)) followJoinInBackground(w.code);
    },
    [],
  );
  return {
    command: start.data?.command ?? null,
    code,
    status: status.data ?? null,
    startError: start.error,
    ended: latest?.stage === 'expired' ? 'expired' : unknown ? 'unknown' : null,
    lostContact: status.error !== null && !unknown,
    renew: () => setRound((n) => n + 1),
  };
}

/** The command, wrapped so all of it can be read before it is run, with a Copy button that answers. */
export function CommandBox({ command }: { command: string }): JSX.Element {
  const ref = useRef<HTMLElement | null>(null);
  const { state, copy } = useCopy(command, ref);
  return (
    <div className="machine-copy-wrap">
      <div className="machine-copy">
        <code ref={ref} data-testid="add-machine-command">
          {command}
        </code>
        <button
          type="button"
          className={`btn machine-copy-btn${state === 'copied' ? ' btn-primary' : ''}`}
          data-testid="add-machine-copy"
          onClick={copy}
        >
          {state === 'copied' ? (
            <>
              <Check size={13} strokeWidth={2.5} /> Copied
            </>
          ) : (
            'Copy'
          )}
        </button>
      </div>
      {state === 'failed' ? (
        <span className="machine-error" role="alert" data-testid="add-machine-copy-failed">
          {COPY_FAILED}
        </span>
      ) : null}
    </div>
  );
}

/** A command that can no longer be used: say so and offer a new one. No stages. */
export function JoinEnded({
  ended,
  onRenew,
}: {
  ended: 'expired' | 'unknown';
  onRenew: () => void;
}): JSX.Element {
  return (
    <div className="machine-ended" data-testid="add-machine-ended" data-reason={ended}>
      <span>
        {ended === 'expired'
          ? 'This command has expired.'
          : 'This command is no longer valid. Patch has forgotten it.'}
      </span>
      <button
        type="button"
        className="machine-secondary"
        data-testid="add-machine-renew"
        onClick={onRenew}
      >
        Get a new command
      </button>
    </div>
  );
}

/** An install that did not finish: the reason in words, the raw detail folded away, and a way forward. */
export function JoinFailed({
  message,
  onRetry,
}: {
  message?: string | undefined;
  onRetry: () => void;
}): JSX.Element {
  return (
    <div className="machine-failed" data-testid="add-machine-failed">
      <span>
        <strong>It did not install.</strong> The other machine could not finish setting up Patch.
      </span>
      {message ? <ErrorDetail detail={message} testId="add-machine-failed-detail" /> : null}
      <button
        type="button"
        className="machine-secondary"
        data-testid="add-machine-retry"
        onClick={onRetry}
      >
        Try again
      </button>
    </div>
  );
}

/** The command, and either a wait for the machine or what it has reported. */
export function JoinPanel({ join }: { join: ReturnType<typeof useJoin> }): JSX.Element {
  const { command, status, startError, ended } = join;
  const load = useQueryView({ data: command ?? undefined, error: startError }, join.renew);
  if (startError) {
    return (
      <div className="machine-ended" data-testid="add-machine-error">
        <span>{joinProblem(startError)}</span>
        <button
          type="button"
          className="machine-secondary"
          data-testid="add-machine-renew"
          onClick={join.renew}
        >
          Try again
        </button>
      </div>
    );
  }
  if (command === null) {
    return <LoadState view={load.view} failed={{ text: '' }} onRetry={load.retry} />;
  }
  if (ended) return <JoinEnded ended={ended} onRenew={join.renew} />;
  if (status?.stage === 'failed') {
    return <JoinFailed message={status.message} onRetry={join.renew} />;
  }
  const stage = status?.stage ?? 'waiting';
  return (
    <ol className="machine-steps" data-testid="add-machine-steps">
      <li>
        <span className="machine-step-title">Run this on it</span>
        <div className="machine-step-body">
          <CommandBox command={command} />
          <span className="machine-muted">Works once, for 15 minutes</span>
        </div>
      </li>
      <li>
        <span className="machine-step-title">It appears here</span>
        <div className="machine-step-body">
          {stage === 'waiting' ? (
            <div className="machine-waiting" data-testid="add-machine-waiting">
              <span className="machine-spin" />
              Waiting for it to connect
            </div>
          ) : (
            <JoinProgress status={status as HostJoinStatus} />
          )}
          {join.lostContact ? (
            <span className="machine-muted" data-testid="add-machine-lost-contact">
              Lost contact with Patch. Still trying…
            </span>
          ) : null}
        </div>
      </li>
    </ol>
  );
}

/** Connected → Download Patch (with its size) → Start agents, each as far as the machine has got. */
export function JoinProgress({
  status,
  showName = true,
}: {
  status: HostJoinStatus;
  showName?: boolean;
}): JSX.Element {
  const done = status.stage === 'done' ? JOIN_STAGES.length : stagesDone(status.stage);
  return (
    <ul className="machine-stages" data-testid="add-machine-stages">
      {showName && status.name ? <li className="machine-stage-name">{status.name}</li> : null}
      {JOIN_STAGES.map((s, i) => {
        const finished = i < done;
        const active = i === done;
        return (
          <li
            key={s.id}
            className={active ? 'active' : ''}
            data-stage={s.id}
            data-state={finished ? 'done' : active ? 'active' : 'todo'}
          >
            {finished ? (
              <span className="machine-tick">
                <Check size={10} strokeWidth={3} />
              </span>
            ) : active ? (
              <span className="machine-spin" />
            ) : (
              <span className="machine-dot" />
            )}
            {s.label}
            {s.id === 'download' && status.total ? (
              <span className="machine-muted">{formatMb(status.total)}</span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
