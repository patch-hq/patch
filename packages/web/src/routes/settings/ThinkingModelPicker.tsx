// The Local voice agent's Thinking model (spec/14 § Voice): one dropdown, like the
// page's other choices. Its list is searchable and grouped by provider, each
// provider's recommended models first and then the rest of its own list. A
// provider without a key is a single line under the dropdown that opens
// Settings → Connected services.

import { useLayoutEffect, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import {
  localModelLabel,
  type LocalModelChoice,
  type LocalModelGroup,
  type LocalModelProvider,
} from '@patch/wire/audio';
import { useSettingsNav } from './ui.js';
import { usePopupPlacement } from '../../lib/popupPlacement.js';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';

type Chosen = { provider: string; id: string };

const labelOf = (m: LocalModelChoice): string =>
  m.unavailable === undefined ? m.label : `${m.label} (unavailable)`;

/** One option's key: a model id is only unique within its provider. */
const keyOf = (m: Chosen): string => `${m.provider}/${m.id}`;

export function ThinkingModelPicker({
  groups,
  chosen,
  disabled,
  onSelect,
}: {
  groups: LocalModelGroup[];
  chosen: Chosen;
  disabled: boolean;
  onSelect: (m: LocalModelChoice) => void;
}): JSX.Element {
  const showSettingsPage = useSettingsNav();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const placement = usePopupPlacement(wrapRef, open);
  const close = (): void => {
    setOpen(false);
    setQuery('');
  };
  useDismissOnClickOff(open, [wrapRef, popupRef], close);
  const [rect, setRect] = useState<{ right: number; top: number; bottom: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    function measure(): void {
      const r = wrapRef.current?.getBoundingClientRect();
      if (r) setRect({ right: window.innerWidth - r.right, top: r.top, bottom: r.bottom });
    }
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open]);

  // A provider without its key or sign-in offers nothing to pick; only the stored choice stays listed.
  const usable = (g: LocalModelGroup): LocalModelChoice[] =>
    [...g.recommended, ...g.rest].filter((m) => g.keyed || keyOf(m) === keyOf(chosen));
  const all = groups.flatMap((g) => [...g.recommended, ...g.rest]);
  const current = all.find((m) => keyOf(m) === keyOf(chosen));
  const groupOf = (g: LocalModelGroup): string =>
    g.note === null ? g.label : `${g.label} · ${g.note}`;
  const q = query.trim().toLowerCase();
  const shown = groups
    .map((g) => ({
      g,
      models: usable(g).filter(
        (m) => q === '' || m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
      ),
    }))
    .filter((x) => x.models.length > 0);

  const popup =
    open && rect !== null ? (
      <div
        ref={popupRef}
        className={`menu model-popup place-${placement.direction} is-portalled thinking-model-list`}
        role="listbox"
        data-testid="voice-local-model-list"
        style={{
          maxHeight: Math.min(placement.maxHeight, 480),
          position: 'fixed',
          right: rect.right,
          ...(placement.direction === 'down'
            ? { top: rect.bottom + 4 }
            : { bottom: window.innerHeight - rect.top + 4 }),
        }}
      >
        <input
          type="text"
          className="thinking-model-search"
          placeholder="Search models"
          aria-label="Search models"
          data-testid="voice-local-model-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        {shown.length === 0 ? (
          <div className="thinking-model-empty">
            {q === '' ? 'No models: add a provider key in Connected services' : 'No model matches'}
          </div>
        ) : null}
        {shown.map(({ g, models }) => (
          <div key={g.provider} data-testid={`voice-local-model-group-${g.provider}`}>
            <div className="model-group-label">{groupOf(g)}</div>
            {models.map((m) => {
              const on = keyOf(m) === keyOf(chosen);
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  className={`menu-item model-option${on ? ' selected' : ''}`}
                  aria-selected={on}
                  data-testid={`voice-local-model-${g.provider}-${m.id}`}
                  onClick={() => {
                    close();
                    if (!on) onSelect(m);
                  }}
                >
                  <span className="model-option-name">{labelOf(m)}</span>
                  {on ? (
                    <span className="model-option-check" aria-hidden>
                      ✓
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    ) : null;

  const owner = groups.find((g) => g.provider === chosen.provider);
  return (
    <div className="thinking-model" data-testid="voice-local-model">
      <div className="thinking-model-wrap" ref={wrapRef}>
        <button
          type="button"
          className="thinking-model-trigger"
          data-testid="voice-local-model-trigger"
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => (open ? close() : setOpen(true))}
        >
          {current
            ? labelOf(current)
            : localModelLabel(chosen.provider as LocalModelProvider, chosen.id)}
          {owner ? <span className="thinking-model-owner"> · {owner.label}</span> : null}
          <span className="thinking-model-caret" aria-hidden>
            ▾
          </span>
        </button>
      </div>
      {groups
        .filter((g) => !g.keyed)
        .map((g) => (
          <button
            key={g.provider}
            type="button"
            className="set-link set-models-addkey"
            data-testid={`voice-local-model-${g.provider}-addkey`}
            onClick={() => showSettingsPage(g.setup.page)}
          >
            {g.setup.text}
          </button>
        ))}
      {popup !== null ? createPortal(popup, document.body) : null}
    </div>
  );
}
