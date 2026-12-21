// SnoozeSheet — the one place a snooze is chosen, for a chat and for a whole
// project (spec/04 § Snooze, spec/14 § Snooze sheet). One list: choosing a row
// snoozes at once, and the toast's Undo covers a mistake. "Pick a time…" and
// "Until done" on a chat with nothing to wait on open a step in the same sheet.
// Opened through `uiStore.openSnoozeSheet` so it outlives the menu that asked.

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { ChevronLeft, Settings } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { openRef } from '../lib/open.js';
import { count } from '@patch/wire';
import { type ChatRow, useChatStore } from '@patch/client';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useUiStore, type SnoozeSheetTarget } from '../stores/uiStore.js';
import { chatsInProject } from '../lib/chatGroups.js';
import { chatName, snooze } from '../lib/snoozeApply.js';
import { ModalOverlay } from './ModalOverlay.js';
import { SnoozeCustomStep } from './SnoozeCustomStep.js';
import { SnoozeGoalStep } from './SnoozeGoalStep.js';
import { SnoozeList } from './SnoozeList.js';

type Step = 'list' | 'custom' | 'goal';

const TITLES: Record<Step, string> = {
  list: 'Snooze',
  custom: 'Pick a time',
  goal: 'Set goal to snooze',
};

/** The rows the sheet snoozes, read from the store: only a change to one of them renders it again. */
function targetRows(
  target: SnoozeSheetTarget,
): (s: { chats: Record<string, ChatRow> }) => ChatRow[] {
  return (s) => {
    if (target.kind === 'project')
      return chatsInProject(Object.values(s.chats), target.folder, target.hostId);
    const ids = target.kind === 'chat' ? [target.chatId] : target.chatIds;
    return ids.flatMap((id) => (s.chats[id] ? [s.chats[id]] : []));
  };
}

function resolveTarget(
  target: SnoozeSheetTarget,
  targets: ChatRow[],
): { targets: ChatRow[]; subtitle: string; name: string } {
  if (target.kind === 'chat') {
    const row = targets[0];
    const name = row ? chatName(row) : '';
    return { targets, subtitle: name, name };
  }
  const chatCount = count(targets.length, 'chat');
  return target.kind === 'project'
    ? { targets, subtitle: `${target.name} · ${chatCount}`, name: target.name }
    : { targets, subtitle: chatCount, name: chatCount };
}

export function SnoozeSheet(): JSX.Element | null {
  const target = useUiStore((s) => s.snoozeSheet);
  return target === null ? null : <SheetBody target={target} />;
}

function SheetBody({ target }: { target: SnoozeSheetTarget }): JSX.Element {
  const close = useUiStore((s) => s.closeSnoozeSheet);
  const rows = useChatStore(useShallow(targetRows(target)));
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState<Step>('list');
  const toList = useCallback(() => setStep('list'), []);
  const { targets, subtitle, name } = resolveTarget(target, rows);
  const single = target.kind === 'chat' ? (targets[0] ?? null) : null;

  useEffect(() => {
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  function apply(until: number): void {
    close();
    if (target.kind === 'chats') useSelectionStore.getState().clear();
    snooze({ targets, until, name, scope: target.kind === 'chat' ? 'chat' : 'set' });
  }

  function openSettings(): void {
    close();
    openRef({ kind: 'settings', page: 'chats' });
  }

  return (
    <ModalOverlay testId="snooze-sheet-overlay">
      <div
        className="modal-backdrop snooze-scrim"
        data-testid="snooze-sheet-scrim"
        onClick={close}
      />
      <div
        className="snooze-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Snooze"
        data-testid="snooze-sheet"
        tabIndex={-1}
        ref={rootRef}
      >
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
              {TITLES[step]}
            </h2>
            <span data-testid="snooze-sheet-subtitle">{subtitle}</span>
          </div>
          <button
            type="button"
            className="snooze-cog"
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
      </div>
    </ModalOverlay>
  );
}
