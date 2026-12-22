import { useState, type JSX } from 'react';
import { Eye, Layers } from 'lucide-react';
import { count, type ChatStatusView } from '@patch/wire';
import { type ChatRow } from '@patch/client';
import { ArtifactsPopover } from './ArtifactsPopover.js';
import { ChipPopover } from './ChipPopover.js';
import { GoalRow } from '../goal/GoalRow.js';
import { RunningPopover } from './RunningPopover.js';

type PopoverKind = 'background' | 'items';
const POPOVER_LABEL: Record<PopoverKind, string> = {
  background: 'Running in the background',
  items: 'Artifacts and pads',
};

/**
 * The status in the chat bar: the goal on the left; on the right a count of what runs in the
 * background and a count of the artifacts and pads. Each opens its own list.
 */
export function ChatChips({
  row,
  status,
  onArchiveItem,
  onEditGoal,
}: {
  row: ChatRow;
  status: ChatStatusView;
  onArchiveItem: (artifactId: string) => void;
  onEditGoal: () => void;
}): JSX.Element {
  const [open, setOpen] = useState<{ kind: PopoverKind; anchor: HTMLElement } | null>(null);
  const toggle = (kind: PopoverKind) => (e: { currentTarget: HTMLElement }) =>
    setOpen(open?.kind === kind ? null : { kind, anchor: e.currentTarget });
  const close = (): void => setOpen(null);
  const { goal, background, items } = status;
  const shown = open && { background: background.length > 0, items: items.length > 0 }[open.kind];
  return (
    <>
      <div className="chips" data-testid="chat-chips">
        {goal ? <GoalRow row={row} onEdit={onEditGoal} /> : null}
      </div>
      {background.length > 0 ? (
        <button
          type="button"
          className="chat-chip chip-count-btn"
          data-testid="background-chip"
          title={POPOVER_LABEL.background}
          aria-label={`${background.length} running in the background`}
          aria-expanded={open?.kind === 'background'}
          onClick={toggle('background')}
        >
          <Eye size={14} aria-hidden />
          <b>{background.length}</b>
        </button>
      ) : null}
      {items.length > 0 ? (
        <button
          type="button"
          className="chat-chip chip-count-btn"
          data-testid="items-chip"
          title={POPOVER_LABEL.items}
          aria-label={count(items.length, 'artifact or pad', 'artifacts and pads')}
          aria-expanded={open?.kind === 'items'}
          onClick={toggle('items')}
        >
          <Layers size={14} aria-hidden />
          <b>{items.length}</b>
        </button>
      ) : null}
      {open && shown ? (
        <ChipPopover
          anchor={open.anchor}
          onClose={close}
          label={POPOVER_LABEL[open.kind]}
          testId={`${open.kind}-popover`}
        >
          {open.kind === 'background' ? (
            <RunningPopover chatId={row.chatId} />
          ) : (
            <ArtifactsPopover artifacts={items} onArchive={onArchiveItem} />
          )}
        </ChipPopover>
      ) : null}
    </>
  );
}
