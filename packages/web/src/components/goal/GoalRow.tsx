import { useEffect, useRef, type JSX } from 'react';
import { Trash2 } from 'lucide-react';
import { goalFraction, goalStateChip, goalStep, type GoalSetView } from '@patch/wire';
import { clearGoal, sendGoalEdit, type ChatRow } from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';
import { Popover } from '../Popover.js';
import { GoalPanel } from './GoalPanel.js';

/** The goal in a line: its mark, the steps done, the step it is on, and a chip only when it is not simply working. */
function GoalButton({
  set,
  open,
  onClick,
}: {
  set: GoalSetView | null;
  open: boolean;
  onClick: () => void;
}): JSX.Element {
  const step = set && goalStep(set);
  const count = set && goalFraction(set);
  const chip = set && goalStateChip(set);
  return (
    <button
      type="button"
      className={`goal-row${set ? '' : ' empty'}`}
      data-tone={chip?.tone}
      data-testid={open ? 'goal-close' : 'goal-chip'}
      title={open ? undefined : step?.title}
      aria-expanded={open}
      onClick={onClick}
    >
      <span className="goal-dot" aria-hidden />
      {open ? <span className="goal-title">Goal</span> : null}
      {count ? <span className="goal-pos">{count}</span> : null}
      {open ? null : <span className="goal-title">{step?.title ?? 'Goal'}</span>}
      {chip ? (
        <span className={`goal-state ${chip.tone}`} data-testid="goal-state">
          {chip.label}
        </span>
      ) : null}
    </button>
  );
}

/** The chat header's goal. Opened, the button is the top of the box its steps are in; what was typed goes to the agent when it closes. */
export function GoalRow({ row }: { row: ChatRow }): JSX.Element {
  const { chatId, goalSet } = row;
  const open = useUiStore((s) => s.goalOpenChatId === chatId);
  const setOpen = useUiStore((s) => s.setGoalOpenChatId);
  const anchor = useRef<HTMLDivElement>(null);
  const close = (): void => setOpen(null);
  useEffect(() => {
    // An edit from before a reload is sent now; one being made is sent when this closes, or the chat is left.
    if (!open) sendGoalEdit(chatId);
    return () => sendGoalEdit(chatId);
  }, [open, chatId]);
  return (
    <>
      <div ref={anchor} className="goal-anchor">
        <GoalButton set={goalSet} open={false} onClick={() => setOpen(open ? null : chatId)} />
      </div>
      {open ? (
        <Popover
          anchorRef={anchor}
          onClose={close}
          role="dialog"
          label="Goal"
          testId="goal-popover"
          className="goal-pop"
          over
        >
          <div className="goal-top">
            <GoalButton set={goalSet} open onClick={close} />
            {goalSet ? (
              <button
                type="button"
                className="icon-btn"
                data-testid="goal-clear-btn"
                aria-label="Clear goal"
                title="Clear goal"
                onClick={() => {
                  clearGoal(chatId);
                  close();
                }}
              >
                <Trash2 size={14} aria-hidden />
              </button>
            ) : null}
          </div>
          <GoalPanel chatId={chatId} set={goalSet} />
        </Popover>
      ) : null}
    </>
  );
}
