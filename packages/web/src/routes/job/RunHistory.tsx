import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { scriptVerdictLine, type Job } from '@patch/wire/jobs';
import { api } from '../../api/rest.js';
import { formatDateTime } from '../../lib/formatDateTime.js';
import { jobChatId } from '../../lib/jobDescribe.js';
import { openRef } from '../../lib/open.js';
import { OpenableLink } from '../../components/OpenableLink.js';

/**
 * What the job is running right now and what is waiting behind its limit
 * (spec/08 § Concurrency). The runs panel below is history; this is the live
 * backlog, so it polls faster — a queue read half a minute late is a queue you
 * cannot watch drain.
 */
export function JobQueuePanel({ job }: { job: Job }): JSX.Element {
  const { data, error } = useQuery({
    queryKey: ['job-queue', job.id],
    queryFn: () => api.jobQueue(job.id),
    refetchInterval: 5_000,
  });
  const limit = data?.concurrency ?? job.concurrency ?? null;
  return (
    <section className="recent-runs job-queue route-card" data-testid="job-queue">
      <div className="recent-runs-head">
        <h3>Queue</h3>
        {limit !== null ? (
          <span className="job-queue-limit" data-testid="job-queue-limit">
            {limit} at a time
          </span>
        ) : null}
      </div>
      {error ? (
        <p className="error">failed to load queue: {(error as Error).message}</p>
      ) : !data || (data.inFlight.length === 0 && data.queued.length === 0) ? (
        <p className="empty">Nothing running or queued.</p>
      ) : (
        <ul onKeyDown={runListKeyDown}>
          {data.inFlight.map((e) => (
            <li key={`f-${e.chatId}-${e.localId}`} data-testid="job-queue-running">
              <span>{formatDateTime(e.startedAt)}</span>
              <span className="status status-running">running</span>
              <ChatLink chatId={e.chatId} className="run-chat-link">
                open chat
              </ChatLink>
            </li>
          ))}
          {data.queued.map((e) => (
            <li key={`q-${e.fireId}`} data-testid="job-queue-waiting">
              <span>{formatDateTime(e.queuedAt)}</span>
              <span className="status status-queued">waiting</span>
              {/* No chat link: a queued fire has not been sent, so the chat it
                  names does not exist yet and the link would dead-end. */}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** How many runs the panel asks for first, and how many each "Show more" adds. */
const RUNS_PAGE = 25;
/** The server's own ceiling (`/api/jobs/:id/runs` clamps to 200). */
const RUNS_MAX = 200;

/**
 * A fire the job's own filter turned away. On a Todoist-triggered job these are
 * almost all of them — every unrelated task edit in the account is a fire — so
 * five rows of `filter-rejected` was the whole panel, and the run you came to
 * look at was never on screen (the user, Patch Updates — "recent runs should filter
 * out rejected by default (add toggle). it should show everything (paginated if
 * necessary)").
 *
 * `filter-error` is deliberately NOT one of these: the filter THREW, which is a
 * fault to see, not a decision to hide.
 */
function isRejectedRun(status: string): boolean {
  // `gate-held` belongs here for exactly the same reason (spec/08 § Gate): on a
  // watcher that fires every five minutes, nearly every row is a hold, and a
  // panel that is 280 holds deep is a panel in which the launch you came to find
  // is not on screen. Hidden is not buried — the toggle is COUNTED, so the count
  // itself says the gate is alive and deciding, and one click shows every hold
  // with the reason it gave.
  //
  // `gate-error` is deliberately NOT one of these, for the same reason
  // `filter-error` is not: the gate BROKE. That is the one thing about a watcher
  // that must never need a click to notice.
  return status === 'filter-rejected' || status === 'gate-held';
}

export function RecentRunsPanel({
  job,
  linkedRun,
}: {
  job: Job;
  linkedRun?: string | undefined;
}): JSX.Element {
  const [limit, setLimit] = useState(RUNS_PAGE);
  const [showRejected, setShowRejected] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['job-runs', job.id, limit],
    queryFn: () => api.jobRuns(job.id, limit),
    refetchInterval: 30_000,
    // Growing the page re-runs the query; without this the list empties back to
    // "No runs yet." for the round trip, which reads as the history vanishing.
    placeholderData: keepPreviousData,
  });
  const runs = data?.runs ?? [];
  const rejected = runs.filter((r) => isRejectedRun(r.status)).length;
  // A gate's holds and a filter's rejections are both fires turned away, but a
  // reader wants different words for them: "held" is what a watcher DOES all day
  // and is the count that proves it is alive, where "rejected" is the noise of a
  // busy Todoist account. Whichever kind this job actually has, name it.
  const heldWord = runs.some((r) => r.status === 'gate-held') ? 'held' : 'rejected';
  const visible = showRejected ? runs : runs.filter((r) => !isRejectedRun(r.status));
  // A full page back means the log probably has more behind it. At the server's
  // ceiling there is nothing left to ask for.
  const more = runs.length >= limit && limit < RUNS_MAX;
  const chatId = jobChatId(job, data?.runs?.[0]?.action?.chatId);
  return (
    <section className="recent-runs route-card" data-testid="recent-runs">
      <div className="recent-runs-head">
        <h3>Recent runs</h3>
        {rejected > 0 ? (
          <button
            type="button"
            className="recent-runs-toggle"
            data-testid="recent-runs-rejected-toggle"
            aria-pressed={showRejected}
            onClick={() => setShowRejected((v) => !v)}
          >
            {showRejected ? `Hide ${heldWord}` : `Show ${rejected} ${heldWord}`}
          </button>
        ) : null}
        {chatId ? (
          <ChatLink chatId={chatId} className="job-chat-link" testId="recent-runs-chat">
            Open chat
          </ChatLink>
        ) : null}
      </div>
      {error ? (
        <p className="error">Couldn't load runs: {(error as Error).message}</p>
      ) : runs.length === 0 ? (
        <p className="empty">No runs yet.</p>
      ) : visible.length === 0 ? (
        // Not the same as "no runs": every one of them was turned away by the
        // filter, and saying so is the answer to "why is nothing happening?".
        <p className="empty" data-testid="recent-runs-all-rejected">
          {heldWord === 'held'
            ? 'Every fire was held by the gate — which is a gate doing its job. Show them to see why.'
            : 'Every run was rejected by the filter.'}
        </p>
      ) : (
        <ul onKeyDown={runListKeyDown}>
          {visible.map((r, i) => (
            <RunRow key={`${r.ts}-${i}`} run={r} linked={linkedRun === String(r.ts)} />
          ))}
        </ul>
      )}
      {more ? (
        <button
          type="button"
          className="recent-runs-more"
          data-testid="recent-runs-more"
          onClick={() => setLimit((n) => Math.min(RUNS_MAX, n + RUNS_PAGE))}
        >
          Show more
        </button>
      ) : null}
    </section>
  );
}

/** One row of `api.jobRuns`. */
type JobRun = Awaited<ReturnType<typeof api.jobRuns>>['runs'][number];

/** A run's chat opens beside the job, so the list stays in view. */
function ChatLink({
  chatId,
  className,
  testId,
  children,
}: {
  chatId: string;
  className: string;
  testId?: string;
  children: string;
}): JSX.Element {
  return (
    <OpenableLink
      opens={{ kind: 'chat', chatId }}
      intent="side"
      className={className}
      data-chat-id={chatId}
      data-testid={testId}
    >
      {children}
    </OpenableLink>
  );
}

/**
 * ↑/↓ in a runs list steps to the previous/next run that has a chat, moving
 * focus and updating the chat pane beside the job to it.
 */
function runListKeyDown(e: ReactKeyboardEvent<HTMLElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const links = Array.from(e.currentTarget.querySelectorAll<HTMLAnchorElement>('a.run-chat-link'));
  const row = (e.target as HTMLElement).closest('li');
  const at = links.findIndex((a) => a.closest('li') === row);
  if (at === -1) return;
  const next = links[at + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
  openRef({ kind: 'chat', chatId: next.dataset['chatId'] ?? '' }, 'side');
}

/**
 * One fire in the Recent runs list.
 *
 * A `script` fire needs more than a status word, and is the reason this is a
 * component rather than a `<li>` inline. Those jobs are GATES: they fire on a
 * tight cron, decide whether there is work, and mostly decide there is not —
 * so an honest run of held fires and a gate that broke three days ago produce
 * the same row, `ok` after `ok` after `ok`, and "why has nothing happened?"
 * has no answer anywhere in the app (the user — "i cant actually dig into when the
 * job gets launched because its in code"). The exit code and output tail were
 * already being recorded; they were simply never rendered.
 *
 * So a script row shows the gate's VERDICT — its last printed line, per the
 * stdout contract on `ScriptAction` — with the rest of the output behind an
 * expander, and links the chat the fire announced. Which makes the two
 * outcomes tell themselves apart at a glance: a launch has a chat link.
 */
function RunRow({ run, linked }: { run: JobRun; linked: boolean }): JSX.Element {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (linked) rowRef.current?.scrollIntoView({ block: 'center' });
  }, [linked]);
  const output = run.action?.output ?? '';
  const verdict = scriptVerdictLine(output);
  // Only a script fire has an exit code, and only a non-zero one is worth the
  // space: `exit 0` on every held fire is the noise this row exists to cut.
  // `null` is a real value — the command was killed before it could report one.
  const code = run.action?.exitCode;
  const badCode = code !== undefined && code !== 0;
  // Worth expanding only when there is more than the headline already on screen.
  const hasMore = output.length > 0 && output.trim() !== verdict;
  return (
    <li className={linked ? 'run-row run-row-linked' : 'run-row'} ref={rowRef} data-linked={linked}>
      <div className="run-row-head">
        <span>{formatDateTime(run.ts)}</span>
        <span className={`status status-${run.status}`}>{run.status}</span>
        {badCode ? (
          <span className="run-exit" data-testid="run-exit">
            {code === null ? 'killed' : `exit ${code}`}
          </span>
        ) : null}
        {run.action?.chatId ? (
          <ChatLink chatId={run.action.chatId} className="run-chat-link">
            open chat
          </ChatLink>
        ) : null}
        {run.error ? <span className="run-error">{run.error}</span> : null}
        {hasMore ? (
          <button
            type="button"
            className="run-output-toggle"
            data-testid="run-output-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'less' : 'output'}
          </button>
        ) : null}
      </div>
      {verdict !== null ? (
        <p className="run-verdict" data-testid="run-verdict">
          {verdict}
        </p>
      ) : null}
      {open ? (
        <pre className="run-output" data-testid="run-output">
          {output}
        </pre>
      ) : null}
    </li>
  );
}
