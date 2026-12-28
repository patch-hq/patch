import { useEffect, type JSX } from 'react';
import {
  QUEUE_EDIT_LABEL,
  QUEUE_PROMOTE_LABEL,
  QUEUE_REMOVE_LABEL,
  queueChip,
  type CreditPause,
} from '@patch/wire';
import { canSendNow, type ChatEventEntry, type DeliveryState } from '@patch/client';
import { ArrowUp, Pencil } from 'lucide-react';
import { CloseIcon } from '../../components/icons.js';

/** The controls under a queued message; their accessible name says when it goes in. */
export function QueuedTools({
  entry,
  queuePos,
  delivery,
  pause,
  onPromote,
  onPromoteHover,
  onEdit,
  onUnqueue,
}: {
  entry: ChatEventEntry;
  queuePos: number | undefined;
  delivery: DeliveryState | null;
  pause: CreditPause | null;
  onPromote: ((localId: string) => void) | undefined;
  onPromoteHover: ((localId: string | null) => void) | undefined;
  /** Absent while the editor is open. */
  onEdit: (() => void) | undefined;
  onUnqueue: ((localId: string) => void) | undefined;
}): JSX.Element {
  const { localId } = entry;
  // A message held for an away host is said once, by its delivery line; the chip keeps what only it says.
  const heldDelivery = entry.delivery?.reason === 'host_away' ? undefined : entry.delivery;
  const chip = queueChip({ position: queuePos ?? 1, delivery: heldDelivery, pause });
  return (
    <div
      className="queued-tools"
      data-testid="queued-tools"
      data-tone={chip.tone}
      role="group"
      aria-label={chip.text}
      title={chip.title}
    >
      {localId && onPromote && canSendNow(entry, delivery) ? (
        <PromoteButton localId={localId} onPromote={onPromote} onHover={onPromoteHover} />
      ) : null}
      {onEdit ? (
        <button
          type="button"
          className="queued-icon queued-edit"
          data-testid="queued-edit"
          aria-label={QUEUE_EDIT_LABEL}
          title={QUEUE_EDIT_LABEL}
          onClick={onEdit}
        >
          <Pencil size={15} aria-hidden="true" />
        </button>
      ) : null}
      {localId && onUnqueue ? (
        <button
          type="button"
          className="queued-icon queued-remove"
          data-testid="queued-remove"
          aria-label={QUEUE_REMOVE_LABEL}
          title={QUEUE_REMOVE_LABEL}
          onClick={() => onUnqueue(localId)}
        >
          <CloseIcon />
        </button>
      ) : null}
    </div>
  );
}

function PromoteButton({
  localId,
  onPromote,
  onHover,
}: {
  localId: string;
  onPromote: (localId: string) => void;
  onHover: ((localId: string | null) => void) | undefined;
}): JSX.Element {
  // The browser sends no mouseleave or blur for a button that is removed under the pointer.
  useEffect(() => () => onHover?.(null), [onHover]);
  return (
    <button
      type="button"
      className="queued-icon queued-promote"
      data-testid="queued-promote"
      aria-label={QUEUE_PROMOTE_LABEL}
      title={QUEUE_PROMOTE_LABEL}
      onClick={() => onPromote(localId)}
      onMouseEnter={() => onHover?.(localId)}
      onMouseLeave={() => onHover?.(null)}
      onFocus={() => onHover?.(localId)}
      onBlur={() => onHover?.(null)}
    >
      <ArrowUp size={16} aria-hidden="true" />
    </button>
  );
}
