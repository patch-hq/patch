// Getting started — a compact card in the sidebar under search (`n of m`, a thin
// bar, ×) that opens a panel listing the steps, each with its action and its own
// × to drop it. Per-step dismissals and "hide for good" are account preferences
// (shared settings `guideStepsDismissed`, `introDismissed`), so they follow the
// person across devices. The card goes when every step is done or dropped.

import type { JSX } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Check } from 'lucide-react';
import { guideStepTitle, type GuideStepId } from '../lib/guide.js';
import { openDictationSetup } from '../lib/dictationSetup.js';
import { useGettingStarted } from '../lib/useGettingStarted.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { CloseIcon } from './icons.js';

export function GettingStartedCard(): JSX.Element | null {
  // The live readings behind the steps are only taken while the card can show.
  const loaded = usePreferencesStore((s) => s.loaded);
  const hidden = usePreferencesStore((s) => s.preferences.introDismissed);
  return loaded && !hidden ? <GettingStartedBody /> : null;
}

function GettingStartedBody(): JSX.Element | null {
  const state = useGettingStarted();
  const open = useUiStore((s) => s.guideOpen);
  const setOpen = useUiStore((s) => s.setGuideOpen);
  const pushError = useUiStore((s) => s.pushError);
  const card = useRef<HTMLDivElement | null>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !card.current) return;
    const r = card.current.getBoundingClientRect();
    setAnchor({ left: r.right + 8, top: r.top });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') setOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  // The panel is gone with the card: nothing left to list.
  useEffect(() => {
    if (!state.visible && open) setOpen(false);
  }, [state.visible, open, setOpen]);

  if (!state.visible) return null;
  const hide = (): void => {
    state
      .hideForGood()
      .catch((e: unknown) =>
        pushError(
          'Could not hide Getting started.',
          undefined,
          e instanceof Error ? e.message : String(e),
        ),
      );
  };
  return (
    <>
      <div
        ref={card}
        className="gs-card"
        data-testid="getting-started-card"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(!open);
          }
        }}
      >
        <div className="gs-head">
          <span>Getting started</span>
          <span className="gs-count">
            <span data-testid="getting-started-count">
              {state.doneCount} of {state.total}
            </span>
            <button
              type="button"
              className="gs-x"
              data-testid="getting-started-hide"
              aria-label="Hide Getting started"
              onClick={(e) => {
                e.stopPropagation();
                hide();
              }}
            >
              <CloseIcon />
            </button>
          </span>
        </div>
        <div
          className="gs-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={state.total}
          aria-valuenow={state.doneCount}
        >
          <span style={{ width: `${(state.doneCount / state.total) * 100}%` }} />
        </div>
      </div>
      {open && anchor
        ? createPortal(
            <>
              <div className="gs-backdrop" onClick={() => setOpen(false)} aria-hidden />
              <div
                className="gs-panel"
                data-testid="getting-started"
                role="dialog"
                aria-label="Getting started"
                style={{ left: anchor.left, top: anchor.top }}
              >
                <div className="gs-title">
                  <span>Getting started</span>
                  <button
                    type="button"
                    className="set-btn ghost"
                    data-testid="getting-started-hide-for-good"
                    onClick={hide}
                  >
                    Hide for good
                  </button>
                </div>
                {state.rows
                  .filter((r) => !r.dismissed)
                  .map((r) => (
                    <GuideStepRow
                      key={r.step.id}
                      id={r.step.id}
                      title={guideStepTitle(r.step, state.progress)}
                      action={r.step.action}
                      to={r.step.to}
                      done={r.done}
                      onDrop={() =>
                        void state
                          .dismissStep(r.step.id)
                          .catch((e: unknown) =>
                            pushError(
                              'Could not drop that step.',
                              undefined,
                              e instanceof Error ? e.message : String(e),
                            ),
                          )
                      }
                      onClose={() => setOpen(false)}
                    />
                  ))}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}

function GuideStepRow({
  id,
  title,
  action,
  to,
  done,
  onDrop,
  onClose,
}: {
  id: GuideStepId;
  title: string;
  action: string;
  to: string | undefined;
  done: boolean;
  onDrop: () => void;
  onClose: () => void;
}): JSX.Element {
  const navigate = useNavigate();
  const go = (): void => {
    onClose();
    if (id === 'dictation') openDictationSetup(navigate);
    else if (to) navigate(to);
  };
  return (
    <div className="gs-row" data-testid={`guide-${id}`} data-done={done ? 'true' : undefined}>
      <span className="gs-row-title">
        {done ? (
          <span className="gs-tick" aria-hidden>
            <Check size={11} strokeWidth={3} />
          </span>
        ) : (
          <span className="gs-dot" aria-hidden />
        )}
        {title}
      </span>
      {done ? null : (
        <span className="gs-row-actions">
          <button type="button" className="set-btn" data-testid={`guide-go-${id}`} onClick={go}>
            {action}
          </button>
          <button
            type="button"
            className="gs-x"
            data-testid={`guide-drop-${id}`}
            aria-label={`Drop ${title}`}
            onClick={onDrop}
          >
            <CloseIcon />
          </button>
        </span>
      )}
    </div>
  );
}
