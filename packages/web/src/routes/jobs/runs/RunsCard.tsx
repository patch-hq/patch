import { useMemo, type JSX, type KeyboardEvent } from 'react';
import { errorCopy } from '@patch/wire';
import { LoadState } from '../../../components/LoadState.js';
import { openRef } from '../../../lib/open.js';
import { useJobRuns } from '../useJobRuns.js';
import type { JobRun } from '../model/runs.js';
import { RunLine, RunRow } from './RunRow.js';
import { stepRun, type NavRun } from './runsNav.js';

const runKey = (r: JobRun): string => `${r.ts}-${r.action?.chatId ?? ''}-${r.status}`;

export function RunsCard({
  jobId,
  marked,
}: {
  jobId: string;
  marked?: string | undefined;
}): JSX.Element {
  const { view, error, load, retry, showHeld, setShowHeld, showMore } = useJobRuns(jobId, marked);

  const order = useMemo<NavRun[]>(
    () => [
      ...(view?.live ?? []).map((f) => ({
        key: `live-${f.chatId}`,
        // A queued fire has not been sent, so the chat it names does not exist yet.
        chatId: f.state === 'running' ? f.chatId : undefined,
      })),
      ...(view?.history ?? []).map((r) => ({ key: runKey(r), chatId: r.action?.chatId })),
    ],
    [view],
  );

  // ↑/↓ moves focus and the chat beside the tab together.
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const from = (e.target as HTMLElement).closest<HTMLElement>('[data-run-key]')?.dataset[
      'runKey'
    ];
    const next = from === undefined ? null : stepRun(order, from, e.key === 'ArrowDown' ? 1 : -1);
    if (!next?.chatId) return;
    e.preventDefault();
    e.currentTarget.querySelector<HTMLElement>(`[data-run-key="${CSS.escape(next.key)}"]`)?.focus();
    openRef({ kind: 'chat', chatId: next.chatId }, 'beside');
  };

  return (
    <section className="runs-card" data-testid="runs-card">
      <h2>
        Runs
        {view && view.heldCount > 0 ? (
          <button
            type="button"
            className={showHeld ? 'chip selected runs-held' : 'chip runs-held'}
            data-testid="runs-held-toggle"
            aria-pressed={showHeld}
            onClick={() => setShowHeld(!showHeld)}
          >
            {showHeld ? `Hide ${view.heldWord}` : `Show ${view.heldCount} ${view.heldWord}`}
          </button>
        ) : null}
      </h2>
      {!view ? (
        <LoadState
          view={load}
          failed={{
            text: error
              ? `Couldn't load runs: ${error.message}`
              : errorCopy.title('loadListFailed').text,
          }}
          onRetry={retry}
        />
      ) : view.live.length + view.history.length === 0 ? (
        <p className="runs-empty">No runs</p>
      ) : (
        <ul onKeyDown={onKeyDown}>
          {view.live.map((f) => (
            <li key={`live-${f.chatId}`} className="run-row" data-testid="run-live">
              <RunLine
                title={f.state === 'running' ? 'Running' : 'Queued'}
                state={f.state === 'running' ? 'running' : 'held'}
                when={f.at}
                what={f.state === 'running' ? 'Running' : 'Queued'}
                chatId={f.state === 'running' ? f.chatId : undefined}
                rowKey={`live-${f.chatId}`}
              />
            </li>
          ))}
          {view.history.map((r) => (
            <RunRow key={runKey(r)} run={r} rowKey={runKey(r)} marked={marked === String(r.ts)} />
          ))}
        </ul>
      )}
      {view?.hasMore ? (
        <button
          type="button"
          className="btn btn-ghost runs-more"
          data-testid="runs-more"
          onClick={showMore}
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}
