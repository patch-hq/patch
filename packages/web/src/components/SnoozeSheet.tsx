// SnoozeSheet — the one place a snooze is chosen, for a chat and for a whole
// project (spec/04 § Snooze, spec/14 § Snooze sheet). A modal sheet: when the
// chats come back, which of them keep running meanwhile, and the single
// button that confirms. Opened through `uiStore.openSnoozeSheet` so it outlives
// the menu or folder header that asked for it.
//
// Choosing a preset only selects it; nothing is applied until the primary
// button (or Enter). The wake time is resolved at that moment — the host only
// ever stores an absolute `snoozedUntil`.

import { useEffect, useRef, useState, type JSX } from 'react';
import { Clock, Settings } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useChatStore } from '../stores/chatStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore, type SnoozeSheetTarget } from '../stores/uiStore.js';
import { ModalOverlay } from './ModalOverlay.js';
import { DateTimeField } from './DateTimeField.js';
import { chatsInProject } from '../lib/chatGroups.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { stripMarkdown } from '../lib/stripMarkdown.js';
import {
  snoozePresets,
  distinctPresets,
  UNTIL_COMPLETE_PRESET,
  UNTIL_COMPLETE_DISABLED_TIP,
  hasWorkToWaitFor,
  formatElapsed,
  formatWakeAt,
  resolveSliderHours,
  SNOOZE_SLIDER_HOURS,
  snoozeSliderLabel,
  type SnoozePreset,
} from '../lib/snoozePresets.js';
import { applySnooze } from '../lib/snoozeApply.js';
import type { ChatRow } from '../stores/types.js';
import { isRunning } from '../stores/types.js';
import { errorCopy } from '@patch/wire';

const CUSTOM = 'custom';
const SLIDER = 'slider';

/** A sensible starting point for Custom: an hour out, rounded up to the next quarter hour. */
function suggestedCustom(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The wake time for the chosen option, or null while there is none to show. */
function wakeFor(
  selected: string | null,
  customValue: string,
  all: ReadonlyArray<SnoozePreset>,
  sliderIndex: number,
): number | null {
  if (selected === null) return null;
  if (selected === SLIDER) return resolveSliderHours(SNOOZE_SLIDER_HOURS[sliderIndex]!);
  if (selected === CUSTOM) {
    // The picker gives a LOCAL wall-clock string; Date parses it in the
    // user's own zone, which is what "snooze until 9am" means to them.
    const at = new Date(customValue).getTime();
    return customValue === '' || Number.isNaN(at) ? null : at;
  }
  return [...all, UNTIL_COMPLETE_PRESET].find((p) => p.id === selected)?.resolve() ?? null;
}

export function SnoozeSheet(): JSX.Element | null {
  const target = useUiStore((s) => s.snoozeSheet);
  return target === null ? null : <SheetBody target={target} />;
}

function SheetBody({ target }: { target: SnoozeSheetTarget }): JSX.Element {
  const close = useUiStore((s) => s.closeSnoozeSheet);
  const pushError = useUiStore((s) => s.pushError);
  const chats = useChatStore((s) => s.chats);
  const delegateUpdates = useChatStore((s) => s.delegateUpdates);
  const navigate = useNavigate();
  const morningHour = usePreferencesStore((s) => s.preferences.snoozeMorningHour);
  const eveningHour = usePreferencesStore((s) => s.preferences.snoozeEveningHour);
  const allPresets = snoozePresets({ morningHour, eveningHour });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [customValue, setCustomValue] = useState('');
  const [sliderIndex, setSliderIndex] = useState(SNOOZE_SLIDER_HOURS.indexOf(3));

  // A project and a multi-selection are both "several chats"; only the title differs.
  const isProject = target.kind !== 'chat';
  const targets: ChatRow[] =
    target.kind === 'project'
      ? chatsInProject(Object.values(chats), target.folder, target.hostId)
      : target.kind === 'chats'
        ? target.chatIds.flatMap((id) => (chats[id] ? [chats[id]!] : []))
        : chats[target.chatId]
          ? [chats[target.chatId]!]
          : [];
  const running = targets.filter((c) => isRunning(c));
  const notRunning = targets.length - running.length;
  const name =
    target.kind === 'project'
      ? target.name
      : target.kind === 'chats'
        ? `${targets.length} chats`
        : stripMarkdown(deriveChatTitle(targets[0]?.name ?? null));
  // A chat or selection needs every chat to have work to wait for; the host
  // refuses the rest. A project waits for the whole project, so one busy chat is enough.
  const canUntilComplete =
    targets.length > 0 &&
    (target.kind === 'project'
      ? targets.some((c) => hasWorkToWaitFor(c, delegateUpdates))
      : targets.every((c) => hasWorkToWaitFor(c, delegateUpdates)));
  const presets = [...distinctPresets(allPresets), UNTIL_COMPLETE_PRESET];
  const wake = wakeFor(selected, customValue, allPresets, sliderIndex);
  const canConfirm = selected !== null && targets.length > 0;

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  function confirm(): void {
    if (!canConfirm) return;
    let at: number;
    if (selected === CUSTOM) {
      if (wake === null) {
        pushError(errorCopy.title('chooseTime'));
        return;
      }
      if (wake <= Date.now()) {
        // NO FALLBACK — a past time is not quietly rounded up to "now".
        pushError(errorCopy.title('timeInPast'));
        return;
      }
      at = wake;
    } else {
      at = wakeFor(selected, '', allPresets, sliderIndex)!;
    }
    close();
    if (target.kind === 'chats') useSelectionStore.getState().clear();
    applySnooze({ targets, until: at, name, isProject, navigate });
  }

  function openSettings(): void {
    close();
    useUiStore.getState().requestSettingsPage('chats');
    navigate('/settings');
  }

  // Esc cancels and Enter confirms, wherever focus is — except on a button of
  // the sheet's own, where Enter does what that button says.
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        confirm();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const wakeText =
    wake === null ? '' : selected === UNTIL_COMPLETE_PRESET.id ? 'complete' : formatWakeAt(wake);
  const primaryLabel =
    wake === null
      ? 'Snooze'
      : isProject
        ? `Snooze ${targets.length} until ${wakeText}`
        : `Snooze until ${wakeText}`;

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
        aria-label={target.kind === 'project' ? `Snooze ${name}` : 'Snooze'}
        data-testid="snooze-sheet"
        tabIndex={-1}
        ref={rootRef}
      >
        <div className="snooze-sheet-head">
          <div className="snooze-sheet-titles">
            <h2 className="display" data-testid="snooze-sheet-title">
              {target.kind === 'project' ? `Snooze ${name}` : 'Snooze'}
            </h2>
            <span data-testid="snooze-sheet-subtitle">
              {isProject ? `${targets.length} ${targets.length === 1 ? 'chat' : 'chats'}` : name}
            </span>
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

        <div className="snooze-presets">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`snooze-preset${selected === p.id ? ' on' : ''}`}
              data-testid={`snooze-sheet-preset-${p.id}`}
              aria-pressed={selected === p.id}
              disabled={p.id === UNTIL_COMPLETE_PRESET.id && !canUntilComplete}
              title={
                p.id === UNTIL_COMPLETE_PRESET.id && !canUntilComplete
                  ? UNTIL_COMPLETE_DISABLED_TIP
                  : undefined
              }
              onClick={() => {
                setSelected(p.id);
                rootRef.current?.focus();
              }}
            >
              <span>{p.label}</span>
              <span className="snooze-preset-at">{formatWakeAt(p.resolve())}</span>
            </button>
          ))}
          <button
            type="button"
            className={`snooze-preset${selected === CUSTOM ? ' on' : ''}`}
            data-testid="snooze-sheet-preset-custom"
            aria-pressed={selected === CUSTOM}
            onClick={() => {
              setSelected(CUSTOM);
              setCustomValue((v) => (v === '' ? suggestedCustom() : v));
            }}
          >
            <span>Custom…</span>
          </button>
        </div>
        <label className="snooze-slider" data-testid="snooze-sheet-slider-row">
          <span className="snooze-slider-label">Or snooze for</span>
          <input
            type="range"
            min={0}
            max={SNOOZE_SLIDER_HOURS.length - 1}
            step={1}
            value={sliderIndex}
            className={selected === SLIDER ? 'on' : ''}
            data-testid="snooze-sheet-slider"
            aria-label="Snooze for"
            aria-valuetext={snoozeSliderLabel(SNOOZE_SLIDER_HOURS[sliderIndex]!)}
            onPointerDown={() => setSelected(SLIDER)}
            onChange={(e) => {
              setSelected(SLIDER);
              setSliderIndex(Number(e.target.value));
            }}
          />
          <span className="snooze-slider-value" data-testid="snooze-sheet-slider-value">
            {selected === SLIDER ? snoozeSliderLabel(SNOOZE_SLIDER_HOURS[sliderIndex]!) : ''}
          </span>
        </label>
        {selected === CUSTOM ? (
          <DateTimeField
            inline
            label={isProject ? 'Snooze all until' : 'Snooze until'}
            value={customValue}
            onChange={setCustomValue}
            testId="snooze-sheet-custom-input"
          />
        ) : null}

        {running.length > 0 ? (
          <div className="snooze-run" data-testid="snooze-sheet-run">
            <div className="snooze-run-head">
              <Clock size={14} aria-hidden />
              Run in background
              <span>{running.length}</span>
            </div>
            {running.map((c) => (
              <div className="snooze-run-item" key={c.chatId} data-testid="snooze-sheet-run-item">
                <span className="badge badge-working" />
                <div>
                  <b>{isProject ? stripMarkdown(deriveChatTitle(c.name)) : 'This chat'}</b>
                  {c.statusSummary ? <span>{stripMarkdown(c.statusSummary)}</span> : null}
                </div>
                {c.runningSince ? (
                  <span className="snooze-run-time">
                    {formatElapsed(Date.now() - c.runningSince)}
                  </span>
                ) : null}
              </div>
            ))}
            {isProject && notRunning > 0 ? (
              <div className="snooze-run-others">+ {notRunning} not running</div>
            ) : null}
          </div>
        ) : null}

        <div className="snooze-rule">Snoozed chats keep running and reappear when scheduled</div>

        <div className="snooze-actions">
          <button
            type="button"
            className="snooze-ghost"
            data-testid="snooze-sheet-cancel"
            onClick={close}
          >
            Cancel
          </button>
          <span className="snooze-actions-gap" />
          <button
            type="button"
            className="snooze-primary"
            data-testid="snooze-sheet-confirm"
            disabled={!canConfirm}
            onClick={confirm}
          >
            <Clock size={15} aria-hidden />
            {primaryLabel}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
