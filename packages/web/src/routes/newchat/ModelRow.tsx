import { useRef, type JSX, type KeyboardEvent, type RefObject } from 'react';
import { compactModelLabel } from '@patch/wire';
import { ModelPicker } from '../../components/ModelPicker.js';
import { modelSpentReason } from '../../lib/credit.js';
import type { PopupPlacement } from '../../lib/popupPlacement.js';
import type { ModelChoice } from './useModelChoice.js';

interface ModelRowProps {
  model: ModelChoice;
  open: boolean;
  setOpen: (open: boolean) => void;
  anchorRef: RefObject<HTMLDivElement | null>;
  placement: PopupPlacement;
}

/** The account default first, then the head of the live catalogue, and the pill that opens the full list. */
export function ModelRow({
  model: m,
  open,
  setOpen,
  anchorRef,
  placement,
}: ModelRowProps): JSX.Element {
  const choose = (id: string): void => {
    m.chooseModel(id);
    setOpen(false);
  };
  const modelIsQuick = m.effectiveModel !== null && m.quickModels.includes(m.effectiveModel);
  // Left/Right walk the chips from the model in force, only while one has focus.
  const quickModelRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  function handleQuickModelKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (m.quickModels.length === 0) return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const currentIndex = m.effectiveModel === null ? -1 : m.quickModels.indexOf(m.effectiveModel);
    const nextIndex =
      currentIndex === -1
        ? e.key === 'ArrowRight'
          ? 0
          : m.quickModels.length - 1
        : (currentIndex + delta + m.quickModels.length) % m.quickModels.length;
    const next = m.quickModels[nextIndex];
    if (next === undefined) return;
    choose(next);
    quickModelRefs.current.get(next)?.focus();
  }
  return (
    <>
      <span className="new-chat-setup-label">Model</span>
      <div className="new-chat-setup-row">
        {m.quickModels.length > 0 ? (
          <div
            className="new-chat-quick new-chat-quick-models"
            data-testid="new-chat-quick-models"
            onKeyDown={handleQuickModelKeyDown}
          >
            {m.quickModels.map((id) => {
              const spentReason = modelSpentReason(id, m.credit.rows, m.credit.apiKeyProviders);
              const spent = spentReason !== null;
              return (
                <button
                  key={id}
                  ref={(el) => {
                    if (el) quickModelRefs.current.set(id, el);
                    else quickModelRefs.current.delete(id);
                  }}
                  type="button"
                  className={`chip model-quick ${id === m.effectiveModel ? 'selected' : ''} ${spent ? 'is-spent' : ''}`}
                  data-testid={`model-quick-${id}`}
                  aria-pressed={id === m.effectiveModel}
                  title={spentReason ?? undefined}
                  disabled={spent || (m.signedOut && !m.hostHasCreditSource)}
                  onClick={() => choose(id)}
                >
                  <span className="quick-label">
                    {compactModelLabel(id, m.catalogModels.find((m) => m.id === id)?.label)}
                  </span>
                  {id === m.hostModel ? <span className="quick-sub">default</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
        <ModelPicker
          selected={m.effectiveModel}
          lockedAccountId={m.preferredAccountId}
          onSelect={choose}
          open={open}
          onToggle={() => setOpen(!open)}
          anchorRef={anchorRef}
          placement={placement}
          testId="new-chat-model"
          disabled={m.signedOut && !m.hostHasCreditSource}
          active={!modelIsQuick && m.effectiveModel !== null}
          {...(modelIsQuick ? { triggerLabel: 'More…' } : {})}
        />
        {m.effectiveModel !== null && m.effectiveModel !== m.accountDefaultModel ? (
          <button
            type="button"
            className="new-chat-make-default"
            data-testid="new-chat-make-default"
            onClick={m.makeDefaultModel}
          >
            Set as default
          </button>
        ) : null}
      </div>
    </>
  );
}
