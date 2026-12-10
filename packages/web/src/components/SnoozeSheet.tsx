// SnoozeSheet — the one place a snooze is chosen, for a chat and for a whole
// project (spec/04 § Snooze, spec/14 § Snooze sheet). One list: choosing a row
// snoozes at once, and the toast's Undo covers a mistake. "Pick a time…" and
// "Until done" on a chat with nothing to wait on open a step in the same sheet.
// Opened through `uiStore.openSnoozeSheet` so it outlives the menu that asked.

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { ChevronLeft, Settings } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { count } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useUiStore, type SnoozeSheetTarget } from '../stores/uiStore.js';
import { chatsInProject } from '../lib/chatGroups.js';
import { chatName, snooze } from '../lib/snoozeApply.js';
import type { ChatRow } from '../stores/types.js';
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

function resolveTarget(
  target: SnoozeSheetTarget,
  chats: Record<string, ChatRow>,
): { targets: ChatRow[]; subtitle: string; name: string } {
  if (target.kind === 'chat') {
    const row = chats[target.chatId];
    const name = row ? chatName(row) : '';
    return { targets: row ? [row] : [], subtitle: name, name };
  }
  const targets =
    target.kind === 'project'
      ? chatsInProject(Object.values(chats), target.folder, target.hostId)
      : target.chatIds.flatMap((id) => (chats[id] ? [chats[id]] : []));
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
  const chats = useChatStore((s) => s.chats);
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState<Step>(target.kind === 'chat' ? (target.step ?? 'list') : 'list');
  const toList = useCallback(() => setStep('list'), []);
  const { targets, subtitle, name } = resolveTarget(target, chats);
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
    snooze(navigate, { targets, until, name, scope: target.kind === 'chat' ? 'chat' : 'set' });
  }

  function openSettings(): void {
    close();
    useUiStore.getState().requestSettingsPage('chats');
    navigate('/settings');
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
