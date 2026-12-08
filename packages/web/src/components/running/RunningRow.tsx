import { type JSX, type KeyboardEvent, type MouseEvent } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import type { RunningItem } from '@patch/wire';
import { formatElapsed } from '../../lib/elapsed.js';
import { formatClock } from '../../lib/formatDateTime.js';
import { KIND_WORD, isLive, shortSpan } from '../../lib/running.js';
import { StatusRow } from '../StatusRow.js';

export interface RunningRowProps {
  item: RunningItem;
  now: number;
  /** Under a folded group: no icon or label word, the kind sits muted before the label. */
  nested?: boolean;
  onOpen?: () => void;
  onStop: () => void;
  onEditCheckIn: () => void;
}

/** A control inside a row that is itself a button, so it is not a nested `<button>`. */
function InlineButton({
  onPress,
  className,
  testId,
  label,
  children,
}: {
  onPress: () => void;
  className?: string;
  testId: string;
  label: string;
  children: React.ReactNode;
}): JSX.Element {
  const press = (e: MouseEvent | KeyboardEvent): void => {
    e.stopPropagation();
    onPress();
  };
  return (
    <span
      className={className}
      data-testid={testId}
      role="button"
      tabIndex={0}
      aria-label={label}
      title={label}
      onClick={press}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        press(e);
      }}
    >
      {children}
    </span>
  );
}

function agentNote(item: Extract<RunningItem, { kind: 'agent' }>, now: number): string | null {
  if (item.status === 'paused') return 'paused';
  if (item.status === 'awaiting-permission') return 'awaiting permission';
  if (item.outOfCredit) return 'out of credit';
  if (item.lastActivityAt === undefined) return null;
  const quiet = now - item.lastActivityAt;
  return quiet < 5_000 ? 'active now' : `active ${shortSpan(quiet)} ago`;
}

function Meta({
  item,
  now,
  onEditCheckIn,
}: Pick<RunningRowProps, 'item' | 'now' | 'onEditCheckIn'>): JSX.Element {
  if (!isLive(item)) {
    return <>{`${item.status} ${formatClock(item.endedAt!)}`}</>;
  }
  const elapsed = formatElapsed(item.startedAt, now);
  if (item.kind === 'agent') {
    const note = agentNote(item, now);
    return <>{note === null ? elapsed : `${note} · ${elapsed}`}</>;
  }
  if (item.kind === 'watch' && item.nextCheckInAt !== undefined) {
    return (
      <>
        <InlineButton
          className="status-checkin"
          testId="running-checkin"
          label="Check-in interval"
          onPress={onEditCheckIn}
        >
          {`check-in ${formatClock(item.nextCheckInAt)}`}
        </InlineButton>
        {` · ${elapsed}`}
      </>
    );
  }
  return <>{elapsed}</>;
}

export function RunningRow({
  item,
  now,
  nested,
  onOpen,
  onStop,
  onEditCheckIn,
}: RunningRowProps): JSX.Element {
  const live = isLive(item);
  const word = KIND_WORD[item.kind];
  return (
    <StatusRow
      nested={nested}
      icon={
        live && !nested ? <LoaderCircle className="status-spinner" size={16} aria-hidden /> : null
      }
      label={nested ? undefined : word}
      className={`${live ? '' : 'status-row-ended'} ${nested ? '' : 'status-row-solo'}`}
      testId="running-item"
      data-kind={item.kind}
      data-ended={live ? 'false' : 'true'}
      onActivate={onOpen}
      activateLabel={onOpen ? `Show ${item.label}` : undefined}
      meta={<Meta item={item} now={now} onEditCheckIn={onEditCheckIn} />}
      action={
        item.canStop ? (
          <InlineButton testId="running-stop" label={`Stop ${item.label}`} onPress={onStop}>
            <X size={14} aria-hidden />
          </InlineButton>
        ) : null
      }
    >
      <>
        {nested ? <span className="status-muted">{word}</span> : null}
        <span className="status-grow" title={item.label}>
          {item.label}
        </span>
        {item.detail ? (
          <span
            className="status-muted status-grow"
            data-testid="running-detail"
            title={item.detail}
          >
            {`· ${item.detail}`}
          </span>
        ) : null}
      </>
    </StatusRow>
  );
}
