// Add a computer or server (spec/05 § Desktop first run, spec/14 § Settings →
// Hosts): the one command a person runs on the other machine, and the stages
// that machine reports as it installs. The first-run step and Settings → Hosts
// → Add show this same command, minted by the server.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api, type HostJoinStatus } from '../api/rest.js';
import { followJoinInBackground, joinInProgress, syncJoinTask } from '../lib/joinTask.js';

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
  const code = err instanceof Error ? err.message : String(err);
  if (code === 'nothing_published') {
    return 'No host build has been published yet, so there is no command to give.';
  }
  if (code === 'no_address') {
    return 'This server has no public address and no relay, so another machine cannot reach it.';
  }
  return `Could not get a command: ${code}`;
}

/** The command, minted once per open, and what the other machine has reported since. */
export function useJoin(enabled = true): {
  command: string | null;
  code: string | null;
  status: HostJoinStatus | null;
  error: unknown;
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
    refetchInterval: (q) => {
      const s = q.state.data?.stage;
      return s === 'done' || s === 'failed' || s === 'expired' ? false : 1000;
    },
    retry: false,
  });
  // What the machine reports feeds the bell's task (spec/09); leaving this
  // screen mid-install ("Continue in background") hands the watching to
  // lib/joinTask, so the task keeps moving with nothing on screen.
  const latest = status.data;
  useEffect(() => {
    if (code !== null && latest !== undefined) syncJoinTask(code, latest);
  }, [code, latest]);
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
    error: start.error ?? status.error,
    renew: () => setRound((n) => n + 1),
  };
}

/** The command in a box with a Copy button that answers. */
export function CommandBox({ command }: { command: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = (): void => {
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <div className="machine-copy">
      <code data-testid="add-machine-command">{command}</code>
      <button
        type="button"
        className={`machine-copy-btn${copied ? ' copied' : ''}`}
        data-testid="add-machine-copy"
        onClick={copy}
      >
        {copied ? (
          <>
            <Check size={13} strokeWidth={2.5} /> Copied
          </>
        ) : (
          'Copy'
        )}
      </button>
    </div>
  );
}

/** The command, and either a wait for the machine or what it has reported. */
export function JoinPanel({ join }: { join: ReturnType<typeof useJoin> }): JSX.Element {
  const { command, status, error } = join;
  if (error) {
    return (
      <div className="machine-error" data-testid="add-machine-error">
        {joinProblem(error)}
      </div>
    );
  }
  if (command === null) return <div className="machine-waiting">…</div>;
  const stage = status?.stage ?? 'waiting';
  return (
    <ol className="machine-steps" data-testid="add-machine-steps">
      <li>
        <span className="machine-step-title">Run this on it</span>
        <div className="machine-step-body">
          <CommandBox command={command} />
          {stage === 'expired' ? (
            <span className="machine-muted">
              This command has expired.{' '}
              <button type="button" className="machine-link" onClick={join.renew}>
                Get a new one
              </button>
            </span>
          ) : (
            <span className="machine-muted">Works once, for 15 minutes</span>
          )}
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
  if (status.stage === 'failed') {
    return (
      <div className="machine-error" data-testid="add-machine-failed">
        <strong>It did not install.</strong> {status.message ?? 'Run the command again.'}
      </div>
    );
  }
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
