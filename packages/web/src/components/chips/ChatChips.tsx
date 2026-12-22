import { useState, type JSX } from 'react';
import { Eye, Layers, Pause, Target } from 'lucide-react';
import { count, goalStateWord, type ChatStatusView } from '@patch/wire';
import { type ChatRow } from '@patch/client';
import { ArtifactsPopover } from './ArtifactsPopover.js';
import { ChipPopover } from './ChipPopover.js';
import { GoalControls } from './GoalControls.js';
import { RunningPopover } from './RunningPopover.js';

type PopoverKind = 'goal' | 'background' | 'items';
const POPOVER_LABEL: Record<PopoverKind, string> = {
  goal: 'Goal',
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
  const shown =
    open &&
    { goal: goal !== null, background: background.length > 0, items: items.length > 0 }[open.kind];
  const word = goal ? goalStateWord(row) : null;
  return (
    <>
      <div className="chips" data-testid="chat-chips">
        {goal ? (
          <button
            type="button"
            className="chat-chip chip-goal"
            data-testid="goal-chip"
            title={goal.text}
            aria-expanded={open?.kind === 'goal'}
            onClick={toggle('goal')}
          >
            {word === 'Paused' || word === 'Needs you' ? (
              <Pause size={14} aria-hidden />
            ) : (
              <Target size={14} className="goal-icon-working" aria-hidden />
            )}
            <b>{word}</b>
            <span className="chip-text">{goal.text}</span>
            {goal.count ? <span className="chip-count">{goal.count}</span> : null}
          </button>
        ) : null}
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
          {open.kind === 'goal' ? (
            <GoalControls
              row={row}
              set={row.goalSet!}
              onEdit={() => {
                close();
                onEditGoal();
              }}
            />
          ) : open.kind === 'background' ? (
            <RunningPopover chatId={row.chatId} />
          ) : (
            <ArtifactsPopover artifacts={items} onArchive={onArchiveItem} />
          )}
        </ChipPopover>
      ) : null}
    </>
  );
}
