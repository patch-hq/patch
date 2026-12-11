import { type JSX, type KeyboardEvent, type MouseEvent } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import { KIND_WORD, activeNote, formatRunElapsed, isLive, type RunningItem } from '@patch/wire';
import { formatClock } from '../../lib/formatDateTime.js';

export interface RunningRowProps {
  item: RunningItem;
  now: number;
  /** Name the kind (Agent, Task…) before the label; off when every row is the same kind. */
  showKind: boolean;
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
  return activeNote(now - item.lastActivityAt);
}

function Meta({
  item,
  now,
  onEditCheckIn,
}: Pick<RunningRowProps, 'item' | 'now' | 'onEditCheckIn'>): JSX.Element {
  if (!isLive(item)) {
    return <>{`${item.status} ${formatClock(item.endedAt!)}`}</>;
  }
  const elapsed = formatRunElapsed(item.startedAt, now);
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
  showKind,
  onOpen,
  onStop,
  onEditCheckIn,
}: RunningRowProps): JSX.Element {
  const live = isLive(item);
  const activate = onOpen
    ? {
        role: 'button',
        tabIndex: 0,
        title: `Show ${item.label}`,
        'aria-label': `Show ${item.label}`,
        onClick: onOpen,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
          e.preventDefault();
          onOpen();
        },
      }
    : {};
  return (
    <div
      className={`prow${live ? '' : ' prow-ended'}`}
      data-testid="running-item"
      data-kind={item.kind}
      data-ended={live ? 'false' : 'true'}
      {...activate}
    >
      {live ? <LoaderCircle className="status-spinner" size={14} aria-hidden /> : null}
      {showKind ? <span className="muted">{KIND_WORD[item.kind]}</span> : null}
      <span className="pn" title={item.label}>
        {item.label}
      </span>
      {item.detail ? (
        <span className="pn muted" data-testid="running-detail" title={item.detail}>
          {`· ${item.detail}`}
        </span>
      ) : null}
      <span className="pt">
        <Meta item={item} now={now} onEditCheckIn={onEditCheckIn} />
      </span>
      {item.canStop ? (
        <InlineButton testId="running-stop" label={`Stop ${item.label}`} onPress={onStop}>
          <X size={14} aria-hidden />
        </InlineButton>
      ) : null}
    </div>
  );
}
