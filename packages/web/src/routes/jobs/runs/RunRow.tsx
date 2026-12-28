import { useEffect, useRef, useState, type JSX } from 'react';
import { scriptVerdictLine } from '@patch/wire/jobs';
import { OpenableLink } from '../../../components/OpenableLink.js';
import { runWords, useChatStore } from '@patch/client';
import { formatWhen } from '../../../lib/formatDateTime.js';
import { STATUS_LABEL, runDot } from '../model/status.js';
import type { JobRun } from '../model/runs.js';

/** The row's main line: what a script printed, else the error, else the outcome, else the chat's name. */
function headline(run: JobRun, verdict: string | null, chatName: string | undefined): string {
  return (
    verdict ?? run.error ?? (run.status === 'ok' ? (chatName ?? '') : STATUS_LABEL[run.status])
  );
}

export function RunLine({
  title,
  state,
  when,
  what,
  wrap,
  detail,
  chatId,
  chip,
  marked,
  rowKey,
  testId,
}: {
  title: string;
  state: string;
  when: number;
  what: string;
  /** The line is a reason: all of it is shown, however long. */
  wrap?: boolean;
  /** Why, when the main line is not the reason. */
  detail?: string | undefined;
  chatId?: string | undefined;
  chip?: string | undefined;
  marked?: boolean;
  rowKey: string;
  testId?: string;
}): JSX.Element {
  const body = (
    <>
      <span className={`dot ${state}`} title={title} />
      <span className="run-when">{formatWhen(when)}</span>
      <span className="run-what">
        <span className={wrap ? 'run-wrap' : undefined} data-testid={testId}>
          {what}
        </span>
        {detail ? <span className="run-error">{detail}</span> : null}
      </span>
      {chip ? (
        <span className="run-chip" data-testid="run-exit">
          {chip}
        </span>
      ) : null}
    </>
  );
  return chatId ? (
    <OpenableLink
      opens={{ kind: 'chat', chatId }}
      intent="beside"
      className="run-line"
      data-run-key={rowKey}
      data-chat-id={chatId}
      aria-current={marked ? 'true' : undefined}
    >
      {body}
    </OpenableLink>
  ) : (
    <div className="run-line" data-run-key={rowKey}>
      {body}
    </div>
  );
}

export function RunRow({
  run,
  rowKey,
  marked,
}: {
  run: JobRun;
  rowKey: string;
  marked: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (marked) ref.current?.scrollIntoView({ block: 'center' });
  }, [marked]);
  const output = run.action?.output ?? '';
  const verdict = scriptVerdictLine(output);
  // `null` is a real exit code: the command was killed before it could report one.
  const code = run.action?.exitCode;
  const chip =
    code === undefined || code === 0 ? undefined : code === null ? 'killed' : `exit ${code}`;
  const { state, tooltip } = runDot(run.status);
  // A check that turned the fire away, or broke, says so in its own words and gives its reason whole.
  const check = run.status === 'gate-held' || run.status === 'gate-error' ? runWords(run) : null;
  const detail = check
    ? run.status === 'gate-error'
      ? (check.reason ?? undefined)
      : undefined
    : verdict !== null
      ? run.error
      : undefined;
  const chatId = run.action?.chatId;
  const chatName = useChatStore((st) => (chatId ? st.chats[chatId]?.name : undefined));
  return (
    <li ref={ref} className="run-row" data-marked={marked}>
      <RunLine
        title={tooltip}
        state={state}
        when={run.ts}
        what={check ? check.line : headline(run, verdict, chatName ?? undefined)}
        wrap={run.status === 'gate-held'}
        detail={detail}
        chatId={chatId}
        chip={chip}
        marked={marked}
        rowKey={rowKey}
        testId={verdict !== null && !check ? 'run-verdict' : undefined}
      />
      {output.trim() !== '' && output.trim() !== verdict ? (
        <button
          type="button"
          className="run-output-toggle"
          data-testid="run-output-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          Output
        </button>
      ) : null}
      {open ? (
        <pre className="run-output" data-testid="run-output">
          {output}
        </pre>
      ) : null}
    </li>
  );
}
