// SnoozeSheet — the one place a snooze is chosen, for a chat and for a whole
// project (spec/04 § Snooze, spec/14 § Snooze sheet). One list: choosing a row
// snoozes at once, and the toast's Undo covers a mistake. "Pick a time…" and
// "Until done" on a chat with nothing to wait on open a step in the same sheet.
// Opened through `uiStore.openSnoozeSheet` so it outlives the menu that asked.

import { useCallback, useState, type JSX } from 'react';
import { ChevronLeft, Settings } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { openRef } from '../lib/open.js';
import {
  SNOOZE_TITLES,
  describeSnoozeTarget,
  snoozeTargetRows,
  useChatStore,
  type SnoozeStep,
  type SnoozeTarget,
} from '@patch/client';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chatName, snooze } from '../lib/snoozeApply.js';
import { Modal } from './Modal.js';
import { SnoozeCustomStep } from './SnoozeCustomStep.js';
import { SnoozeGoalStep } from './SnoozeGoalStep.js';
import { SnoozeList } from './SnoozeList.js';

export function SnoozeSheet(): JSX.Element | null {
  const target = useUiStore((s) => s.snoozeSheet);
  return target === null ? null : <SheetBody target={target} />;
}

function SheetBody({ target }: { target: SnoozeTarget }): JSX.Element {
  const close = useUiStore((s) => s.closeSnoozeSheet);
  const rows = useChatStore(useShallow((s) => snoozeTargetRows(s.chats, target)));
  const [step, setStep] = useState<SnoozeStep>('list');
  const toList = useCallback(() => setStep('list'), []);
  const { name, subtitle, scope, single } = describeSnoozeTarget(target, rows, chatName);

  function apply(until: number): void {
    close();
    if (target.kind === 'chats') useSelectionStore.getState().clear();
    snooze({ targets: rows, until, name, scope });
  }

  function openSettings(): void {
    close();
    openRef({ kind: 'settings', page: 'chats' });
  }

  return (
    <Modal testId="snooze-sheet" label="Snooze" className="snooze-sheet" onClose={close}>
      <div className="snooze-sheet-head">
        <div className="snooze-sheet-titles">
          {step === 'list' ? null : (
            <button
              type="button"
              className="snooze-back"
              data-testid="snooze-sheet-back"
              onClick={toList}
            >
              <ChevronLeft size={14} aria-hidden />
              Snooze
            </button>
          )}
          <h2 className="display" data-testid="snooze-sheet-title">
            {SNOOZE_TITLES[step]}
          </h2>
          <span data-testid="snooze-sheet-subtitle">{subtitle}</span>
        </div>
        <button
          type="button"
          className="icon-btn snooze-cog"
          aria-label="Snooze settings"
          title="Snooze settings"
          data-testid="snooze-sheet-settings"
          onClick={openSettings}
        >
          <Settings size={16} aria-hidden />
        </button>
      </div>
      {step === 'list' ? (
        <SnoozeList
          row={single}
          onPick={apply}
          onGoal={() => setStep('goal')}
          onCustom={() => setStep('custom')}
        />
      ) : step === 'custom' ? (
        <SnoozeCustomStep onSnooze={apply} />
      ) : single ? (
        <SnoozeGoalStep row={single} onBack={toList} onDone={close} />
      ) : null}
    </Modal>
  );
}
