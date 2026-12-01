// The one tool-call box and the pieces it is made of (spec/14 ## Main chat
// panel — Tool calls). Used by every tool call, run and hand-off row.

import { useEffect, useState } from 'react';
import { Check, CircleAlert } from 'lucide-react';
import { getActiveWs } from '../api/ws.js';
import { formatElapsed } from '../lib/backgroundTasks.js';
import { CloseIcon } from './icons.js';

// Not a <button>: it sits inside the row's own summary button.
function CancelCommandButton({ onCancel }: { onCancel: () => void }): JSX.Element | null {
  // Asked once, no confirmation; the spinner keeps going until the call returns.
  const [asked, setAsked] = useState(false);
  if (asked) return <span className="tool-cancelling">Cancelling…</span>;
  return (
    <span
      role="button"
      tabIndex={0}
      className="tool-cancel"
      data-testid="tool-cancel"
      title="Cancel command"
      aria-label="Cancel command"
      onClick={(e) => {
        e.stopPropagation();
        setAsked(true);
        onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          setAsked(true);
          onCancel();
        }
      }}
    >
      <CloseIcon />
    </span>
  );
}

// Spinner and ticking elapsed time on a tool row whose call has not returned.
function ToolRunning({
  since,
  turnSince,
}: {
  since: number | undefined;
  turnSince?: number | undefined;
}): JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === undefined && turnSince === undefined) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since, turnSince]);
  return (
    <span className="tool-running" data-testid="tool-running">
      {since !== undefined ? (
        <span data-testid="tool-running-elapsed">
          {turnSince !== undefined ? 'this step ' : ''}
          {formatElapsed(since, now)}
        </span>
      ) : null}
      {turnSince !== undefined ? (
        <span data-testid="tool-running-turn">whole turn {formatElapsed(turnSince, now)}</span>
      ) : null}
    </span>
  );
}

// Generic collapse/expand wrapper. Collapsed shows only the one-line summary;
// the full payload mounts on expand. Plain React state (not <details>) so the
// collapsed state is assertable and the expanded body is unambiguous.
// Open state of tool rows, keyed by call id. A lone in-progress call becomes
// part of a group when the next call arrives, which remounts it; without this
// the row the user just tapped open snaps shut under their finger.
export const toolRowOpen = new Map<string, boolean>();

// Calls the user asked to cancel. The chip only shows once the call comes back
// as an error, so a cancel that raced a normal finish says nothing.
export const cancelRequested = new Set<string>();

export function requestToolCancel(chatId: string, callId: string): void {
  cancelRequested.add(callId);
  getActiveWs()?.send({ type: 'chat.tool_cancel_request', chatId, callId });
}

/** How a tool-call box stands: its icon is the state. */
export type ToolBoxState = 'done' | 'working' | 'failed';

/** The clock time on the right of a box: when the call began, 24-hour. */
export function boxTime(at: number | undefined): string | undefined {
  if (at === undefined) return undefined;
  return new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

/**
 * The ONE tool-call box (spec/14 ## Main chat panel — Tool calls): an icon that
 * is the call's state (green tick done, orange dot working, red alert failed),
 * a plain sentence of what happened, where it came from underneath, and the
 * time on the right. Tapping opens the args and result. Every tool call, run
 * and hand-off is drawn by this; quiet furniture rows (notes, triggers) pass a
 * `variant` and no state.
 */
export function ToolDisclosure({
  openKey,
  testid,
  summary,
  source,
  state,
  time,
  detail,
  variant,
  badge,
  defaultOpen,
  runningSince,
  onCancel,
  cancelledChip,
  failedReason,
  attrs,
  extra,
}: {
  /** Always visible under the header, whether or not the box is open (a link the point of the row is one click). */
  extra?: JSX.Element;
  /** Why a run's label failed: shown as a mark on the box, not passed off as the label. */
  failedReason?: string;
  /** Extra data attributes on the box. */
  attrs?: Record<string, string | number>;
  /** Cancel this one running command; the turn carries on. */
  onCancel?: () => void;
  /** The user cancelled this command and it has come back. */
  cancelledChip?: boolean;
  /** Present while the call is running: the elapsed time when `at` (the real start) is known. */
  runningSince?: { at: number | undefined; turn?: number | undefined };
  /** Call id this row's open state survives remounts under. */
  openKey?: string;
  testid: string;
  summary: string;
  /** Where the call came from, under the sentence. */
  source?: string;
  /** The icon: the call's state. */
  state?: ToolBoxState;
  /** Clock time on the right. */
  time?: string | undefined;
  detail: JSX.Element;
  /** Extra class on the container, for a row that reads quieter than a tool call. */
  variant?: string;
  /** Mark shown instead of the state icon, saying where the row came from. */
  badge?: JSX.Element;
  /** Initial expand state. Defaults to collapsed; a click always still toggles it. */
  defaultOpen?: boolean;
}): JSX.Element {
  const [open, setOpenState] = useState(
    (openKey !== undefined ? toolRowOpen.get(openKey) : undefined) ?? defaultOpen ?? false,
  );
  const setOpen = (fn: (v: boolean) => boolean): void => {
    setOpenState((v) => {
      const next = fn(v);
      if (openKey !== undefined) toolRowOpen.set(openKey, next);
      return next;
    });
  };
  return (
    <div
      className={`tool-call${variant ? ` ${variant}` : ''}${open ? ' open' : ''}`}
      data-testid={testid}
      data-open={open}
      {...(state ? { 'data-state': state } : {})}
      {...attrs}
    >
      <button
        type="button"
        className="tool-summary"
        data-testid={`${testid}-summary`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {badge ?? (state ? <ToolIcon state={state} /> : null)}
        <span className="tool-text">
          <span className="tool-summary-text">{summary}</span>
          {source !== undefined ? (
            <span className="tool-source" data-testid="tool-source">
              {source}
            </span>
          ) : null}
        </span>
        {runningSince !== undefined ? (
          <ToolRunning since={runningSince.at} turnSince={runningSince.turn} />
        ) : time !== undefined ? (
          <span className="tool-time" data-testid="tool-time">
            {time}
          </span>
        ) : null}
        {failedReason !== undefined ? (
          <span
            className="tool-summary-failed"
            data-testid="tool-group-summary-failed"
            data-tooltip-full=""
            role="img"
            aria-label={`Summary failed: ${failedReason}`}
            title={`Summary failed: ${failedReason}`}
          >
            <CircleAlert size={16} strokeWidth={2} aria-hidden />
          </span>
        ) : null}
        {cancelledChip ? (
          <span className="tool-cancelled-chip" data-testid="tool-cancelled">
            Cancelled by you
          </span>
        ) : null}
        {runningSince !== undefined && onCancel ? (
          <CancelCommandButton onCancel={onCancel} />
        ) : null}
      </button>
      {extra}
      {open ? (
        <div className="tool-detail" data-testid={`${testid}-detail`}>
          {detail}
        </div>
      ) : null}
    </div>
  );
}

function ToolIcon({ state }: { state: ToolBoxState }): JSX.Element {
  return (
    <span className="tool-icon" data-testid="tool-icon" data-state={state} aria-hidden>
      {state === 'done' ? (
        <Check size={16} strokeWidth={2.4} />
      ) : state === 'failed' ? (
        <CircleAlert size={16} strokeWidth={2.2} />
      ) : (
        <span className="tool-icon-dot" />
      )}
    </span>
  );
}
