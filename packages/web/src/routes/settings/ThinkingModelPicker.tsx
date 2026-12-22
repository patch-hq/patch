// The Local voice agent's Thinking model (spec/14 § Voice): one dropdown, like the
// page's other choices. Its list is searchable and grouped by provider, each
// provider's recommended models first and then the rest of its own list. A
// provider without a key is a single line under the dropdown that opens
// Settings → Connected services.

import { useState, type JSX } from 'react';
import {
  localModelLabel,
  type LocalModelChoice,
  type LocalModelGroup,
  type LocalModelProvider,
} from '@patch/wire/audio';
import { useSettingsNav } from './ui.js';
import { MenuButton } from '../../components/MenuButton.js';

type Chosen = { provider: string; id: string };

const labelOf = (m: LocalModelChoice): string =>
  m.unavailable === undefined ? m.label : `${m.label} (unavailable)`;

/** One option's key: a model id is only unique within its provider. */
const keyOf = (m: Chosen): string => `${m.provider}/${m.id}`;

/** The searchable list; mounted while the dropdown is open, so its search starts empty each time. */
function ModelList({
  groups,
  chosen,
  onSelect,
  close,
}: {
  groups: LocalModelGroup[];
  chosen: Chosen;
  onSelect: (m: LocalModelChoice) => void;
  close: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  // A provider without its key or sign-in offers nothing to pick; only the stored choice stays listed.
  const usable = (g: LocalModelGroup): LocalModelChoice[] =>
    [...g.recommended, ...g.rest].filter((m) => g.keyed || keyOf(m) === keyOf(chosen));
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

  return (
    <>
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
    </>
  );
}

export function ThinkingModelPicker({
  groups,
  chosen,
  onSelect,
}: {
  groups: LocalModelGroup[];
  chosen: Chosen;
  onSelect: (m: LocalModelChoice) => void;
}): JSX.Element {
  const showSettingsPage = useSettingsNav();
  const current = groups
    .flatMap((g) => [...g.recommended, ...g.rest])
    .find((m) => keyOf(m) === keyOf(chosen));
  const owner = groups.find((g) => g.provider === chosen.provider);
  return (
    <div className="thinking-model" data-testid="voice-local-model">
      <MenuButton
        className="thinking-model-wrap"
        triggerProps={{
          className: 'thinking-model-trigger',
          'data-testid': 'voice-local-model-trigger',
        }}
        popup="listbox"
        popupClassName="model-popup thinking-model-list"
        popupTestId="voice-local-model-list"
        align="end"
        maxHeight={480}
        trigger={
          <>
            {current
              ? labelOf(current)
              : localModelLabel(chosen.provider as LocalModelProvider, chosen.id)}
            {owner ? <span className="thinking-model-owner"> · {owner.label}</span> : null}
            <span className="thinking-model-caret" aria-hidden>
              ▾
            </span>
          </>
        }
      >
        {(close) => <ModelList groups={groups} chosen={chosen} onSelect={onSelect} close={close} />}
      </MenuButton>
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
    </div>
  );
}
