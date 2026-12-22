import { useState, type JSX } from 'react';
import { goalFraction, goalStateChip } from '@patch/wire';
import type { ChatRow } from '@patch/client';
import { ChipPopover } from '../chips/ChipPopover.js';
import { GoalPanel } from './GoalPanel.js';
import { JudgeTranscript } from './JudgeTranscript.js';

/** The chat header's goal: where the set is, the goal being worked on, and a chip only when it is not simply working. */
export function GoalRow({ row, onEdit }: { row: ChatRow; onEdit: () => void }): JSX.Element | null {
  const set = row.goalSet;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [judge, setJudge] = useState<string | null>(null);
  if (!set) return null;
  const shown = set.goals[Math.min(set.current, set.goals.length - 1)]!;
  const position = set.goals.length > 1 ? goalFraction(set) : null;
  const chip = goalStateChip(set, row.chatStatus?.state === 'waiting_for_user');
  return (
    <>
      <button
        type="button"
        className="goal-row"
        data-testid="goal-chip"
        title={shown.title}
        aria-expanded={anchor !== null}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <span className="goal-dot" aria-hidden />
        {position ? <span className="goal-pos">{position}</span> : null}
        <span className="goal-title">{shown.title}</span>
        {chip ? (
          <span className={`goal-state ${chip.tone}`} data-testid="goal-state">
            {chip.label}
          </span>
        ) : null}
      </button>
      {anchor ? (
        <ChipPopover
          anchor={anchor}
          onClose={() => setAnchor(null)}
          label="Goal"
          testId="goal-popover"
        >
          <GoalPanel
            chatId={row.chatId}
            set={set}
            onOpenJudge={(id) => {
              setAnchor(null);
              setJudge(id);
            }}
            onEdit={() => {
              setAnchor(null);
              onEdit();
            }}
          />
        </ChipPopover>
      ) : null}
      {judge ? (
        <JudgeTranscript chatId={row.chatId} judgeChatId={judge} onClose={() => setJudge(null)} />
      ) : null}
    </>
  );
}
